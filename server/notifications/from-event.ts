import type { Database } from '../db/database'
import type { WorkflowEvent } from '../jobs/workflow-dispatcher'
import { callerPhone } from '../lib/contact-match'
import { invoiceTotalCents } from '../lib/invoice-math'
import { formatMoneyCents, proposalTotalCents, readLineItems } from '../lib/proposal-math'
import { isTestSubmission } from '../lib/sending/lead-alert'
import type { InvoiceItem } from '../repos/invoices-repo'
import type { Alert } from './deliver'

const MAX_BODY = 160

/** The person an alert is about, joined onto every record below as p_*. */
export const PERSON = `c.name AS p_name, c.phones AS p_phones, c.emails AS p_emails, c.owner_id AS p_owner`
export interface Person {
  p_name: string | null
  p_phones: string[] | null
  p_emails: string[] | null
  p_owner: string | null
}

/** (555) 555-0101 for a US number; anything else as it was saved. */
export function phoneText(raw: string | null | undefined): string {
  const us = /^\+?1?(\d{3})(\d{3})(\d{4})$/.exec(raw ?? '')
  return us ? `(${us[1]}) ${us[2]}-${us[3]}` : (raw ?? '')
}

/** One line, short enough for a lock screen. */
export function oneLine(text: string | null | undefined): string {
  const line = (text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > MAX_BODY ? `${line.slice(0, MAX_BODY - 1).trimEnd()}…` : line
}

export const reach = (p: Person) => phoneText(p.p_phones?.[0]) || p.p_emails?.[0] || ''
export const who = (p: Person) => p.p_name?.trim() || reach(p) || 'Someone'
export const join = (...parts: (string | null | undefined)[]) => oneLine(parts.filter(Boolean).join(' · '))
export const money = (cents: number | string | null, currency?: string) => (Number(cents) > 0 ? formatMoneyCents(Number(cents), currency) : '')

export function whenText(at: string | Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(at)).replace(/\u202f/g, ' ')
}

/** The words for something that just happened, or null when nobody needs a buzz for it.
 *  Reads the saved record, so what the alert says is what the app will show. */
export async function alertForEvent(db: Database, event: WorkflowEvent): Promise<Alert | null> {
  const loc = event.locationId
  const [, record = '', ...rest] = event.eventKey.split(':')
  const id = rest.join(':')
  const one = async <T>(sql: string): Promise<(T & Person) | null> =>
    (await db.query<T & Person>(sql, [loc, id]))[0] ?? null
  const make = (a: Pick<Alert, 'kind' | 'title' | 'body' | 'target' | 'assigneeId'>): Alert => ({
    locationId: loc, eventKey: event.eventKey, actorId: event.actorId ?? null, ...a, title: oneLine(a.title),
  })

  switch (event.triggerType) {
    case 'inbound_message':
    case 'text_failed': {
      const m = await one<{ body: string | null; has_files: boolean; conversation_id: string; assignee: string | null }>(
        `SELECT m.body, m.conversation_id, jsonb_array_length(coalesce(m.attachments, '[]')) > 0 AS has_files, v.assignee, ${PERSON}
           FROM messages m JOIN conversations v ON v.id = m.conversation_id LEFT JOIN contacts c ON c.id = m.contact_id
          WHERE m.location_id = $1 AND m.id = $2`,
      )
      if (!m) return null
      const failed = event.triggerType === 'text_failed'
      return make({
        kind: failed ? 'message_failed' : 'message',
        title: failed ? `Text to ${who(m)} did not send` : who(m),
        body: oneLine(m.body) || (m.has_files ? 'Sent an attachment' : 'New message'),
        target: { screen: 'conversation', id: m.conversation_id },
        assigneeId: m.assignee ?? m.p_owner,
      })
    }

    case 'contact_created': {
      const c = (
        await db.query<Person & { id: string; has_message: boolean }>(
          `SELECT c.id, ${PERSON}, EXISTS (SELECT 1 FROM messages m WHERE m.location_id = $1 AND m.contact_id = c.id) AS has_message
             FROM contacts c WHERE c.location_id = $1 AND c.id = $2`,
          [loc, event.contactId],
        )
      )[0]
      if (!c) return null
      // A first text already alerts as a message; "new lead" on top of it would buzz twice for one thing.
      if (record === 'contact' && c.has_message) return null
      const from = await leadSource(db, loc, record, id)
      if (from?.test) return null
      return make({
        kind: 'new_lead', title: `New lead: ${who(c)}`, body: join(from?.name, reach(c)),
        target: { screen: 'contact', id: c.id }, assigneeId: c.p_owner,
      })
    }

    case 'appointment_booked': {
      const a = await one<{ title: string; starts_at: string; timezone: string }>(
        `SELECT a.title, a.starts_at, k.timezone, ${PERSON}
           FROM appointments a JOIN calendars k ON k.id = a.calendar_id LEFT JOIN contacts c ON c.id = a.contact_id
          WHERE a.location_id = $1 AND a.id = $2`,
      )
      if (!a) return null
      const known = Boolean(a.p_name || reach(a))
      return make({
        kind: 'booking', title: known ? `${who(a)} booked` : 'New appointment', body: join(a.title, whenText(a.starts_at, a.timezone)),
        target: { screen: 'appointment', id }, assigneeId: a.p_owner,
      })
    }

    case 'opportunity_created':
    case 'deal_stage_changed':
    case 'deal_status_changed': {
      // The move or change is read from its own saved row, so a later one cannot reword an earlier alert.
      const [from, status] = {
        opportunity_created: ['opportunities x JOIN opportunities o ON o.id = x.id JOIN pipeline_stages s ON s.id = o.stage_id', 'o.status'],
        deal_stage_changed: ['opportunity_stage_moves x JOIN opportunities o ON o.id = x.opportunity_id JOIN pipeline_stages s ON s.id = x.stage_id', 'o.status'],
        deal_status_changed: ['opportunity_status_changes x JOIN opportunities o ON o.id = x.opportunity_id JOIN pipeline_stages s ON s.id = o.stage_id', 'x.status'],
      }[event.triggerType]
      const d = await one<{ id: string; name: string; value_cents: string; assignee: string | null; stage: string; status: string }>(
        `SELECT o.id, o.name, o.value_cents, o.assignee, s.name AS stage, ${status} AS status, ${PERSON}
           FROM ${from} LEFT JOIN contacts c ON c.id = o.contact_id
          WHERE x.location_id = $1 AND x.id = $2`,
      )
      if (!d) return null
      const shared = { target: { screen: 'deal', id: d.id }, assigneeId: d.assignee ?? d.p_owner }
      const person = d.p_name || reach(d)
      if (event.triggerType === 'opportunity_created')
        return make({ kind: 'deal_moved', title: `New deal: ${d.name}`, body: join(d.stage, money(d.value_cents)), ...shared })
      if (event.triggerType === 'deal_stage_changed')
        return make({ kind: 'deal_moved', title: `${d.name} moved to ${d.stage}`, body: join(person, money(d.value_cents)), ...shared })
      if (d.status !== 'won' && d.status !== 'lost') return null
      return make({ kind: 'deal_won', title: `Deal ${d.status}: ${d.name}`, body: join(person, money(d.value_cents)), ...shared })
    }

    case 'payment_received': {
      const i = await one<{ number: string; currency: string; items: InvoiceItem[] }>(
        `SELECT i.number, i.currency, i.items, ${PERSON} FROM invoices i LEFT JOIN contacts c ON c.id = i.contact_id
          WHERE i.location_id = $1 AND i.id = $2`,
      )
      if (!i) return null
      return make({
        kind: 'payment', title: `${formatMoneyCents(invoiceTotalCents(i.items), i.currency)} paid`,
        body: join(i.p_name || reach(i), `Invoice ${i.number}`), target: { screen: 'invoice', id }, assigneeId: i.p_owner,
      })
    }

    case 'proposal_signed': {
      const p = await one<{ title: string; currency: string; content: Record<string, unknown>; signer_name: string | null }>(
        `SELECT p.title, p.currency, p.content, p.signer_name, ${PERSON} FROM proposals p LEFT JOIN contacts c ON c.id = p.contact_id
          WHERE p.location_id = $1 AND p.id = $2`,
      )
      if (!p) return null
      return make({
        kind: 'proposal_signed', title: `${p.signer_name || who(p)} signed`,
        body: join(p.title, money(proposalTotalCents(readLineItems(p.content)), p.currency)),
        target: { screen: 'proposal', id }, assigneeId: p.p_owner,
      })
    }

    case 'call_missed':
    case 'voicemail_left': {
      const k = await one<{ contact_id: string | null; from_number: string | null; transcript: string | null }>(
        `SELECT k.contact_id, k.from_number, k.transcript, ${PERSON} FROM calls k LEFT JOIN contacts c ON c.id = k.contact_id
          WHERE k.location_id = $1 AND k.id = $2`,
      )
      if (!k) return null
      const number = phoneText(callerPhone(k.from_number))
      const caller = k.p_name || number || 'Unknown caller'
      const voicemail = event.triggerType === 'voicemail_left'
      return make({
        kind: voicemail ? 'voicemail' : 'missed_call', title: `${voicemail ? 'Voicemail' : 'Missed call'}: ${caller}`,
        body: (voicemail && oneLine(k.transcript)) || number || 'No number shown',
        target: k.contact_id ? { screen: 'contact', id: k.contact_id } : { screen: 'calls' }, assigneeId: k.p_owner,
      })
    }

    default:
      return null
  }
}

/** Which form, survey or funnel a lead came in through, and whether it was only a test. */
async function leadSource(db: Database, loc: string, record: string, id: string): Promise<{ name: string; test: boolean } | null> {
  const sql = {
    form_submission: 'SELECT f.name, s.values FROM form_submissions s JOIN forms f ON f.id = s.form_id WHERE s.location_id = $1 AND s.id = $2',
    survey_submission: 'SELECT f.name, s.values FROM survey_submissions s JOIN surveys f ON f.id = s.survey_id WHERE s.location_id = $1 AND s.id = $2',
    // A funnel entry's only saved record is its timeline row, which holds the funnel's slug and not the answers.
    funnel_submission: "SELECT f.name, NULL AS values FROM timeline_events s JOIN funnels f ON f.location_id = s.location_id AND f.slug = s.payload->>'funnel' WHERE s.location_id = $1 AND s.id = $2",
  }[record]
  if (!sql) return null
  const row = (await db.query<{ name: string; values: Record<string, string> | null }>(sql, [loc, id]))[0]
  return row ? { name: row.name, test: isTestSubmission(row.values ?? {}) } : null
}
