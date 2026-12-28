import { nanoid } from 'nanoid'
import type { Database } from '../db/database'
import type { WorkflowEvent } from '../jobs/workflow-dispatcher'
import type { Alert } from './deliver'
import { alertForEvent, join, money, oneLine, PERSON, type Person, reach, who } from './from-event'
import { loadSettings, DEFAULT_TIMEZONE, whenText } from './settings'

// Alerts for things people (or the AI) do in the app that no automation event covers.
// Contract: workflows/app-notifications/CONTEXT.md

export type Notify = (alert: Alert) => void | Promise<void>
interface Deps {
  db: Database
  notify?: Notify
}

/** Raise an alert after the work is saved. A lost alert is logged and never fails the work. */
async function tell(deps: Deps, build: () => Promise<Alert | null>): Promise<void> {
  if (!deps.notify) return
  try {
    const alert = await build()
    if (alert) await deps.notify(alert)
  } catch (err) {
    console.error('Could not raise an alert:', err instanceof Error ? err.message : err)
  }
}

const ASSIGNED = {
  conversation: { table: 'conversations', column: 'assignee', words: 'assigned you a conversation' },
  contact: { table: 'contacts', column: 'owner_id', words: 'assigned you a contact' },
  deal: { table: 'opportunities', column: 'assignee', words: 'assigned you a deal' },
  task: { table: 'contact_tasks', column: 'assignee', words: 'gave you a task' },
  appointment: { table: 'appointments', column: 'assignee', words: 'gave you an appointment' },
} as const
export type Assignable = keyof typeof ASSIGNED

/** Who has it now. Read before the change so that saving the same person again stays quiet. */
export async function assigneeBefore(deps: Deps, what: Assignable, loc: string, id: string): Promise<string | null> {
  if (!deps.notify) return null
  const { table, column } = ASSIGNED[what]
  const [row] = await deps.db.query<{ held_by: string | null }>(
    `SELECT ${column} AS held_by FROM ${table} WHERE location_id = $1 AND id = $2`, [loc, id],
  )
  return row?.held_by ?? null
}

/** Tell the new person, and only them, that something is now theirs. */
export async function tellAssigned(
  deps: Deps,
  a: { what: Assignable; loc: string; id: string; to: string | null | undefined; before?: string | null; by?: string; eventKey?: string },
): Promise<void> {
  const { what, loc, id, to, by } = a
  if (!to || to === (a.before ?? null)) return
  await tell(deps, async () => {
    const giver = await giverName(deps.db, by)
    // Marking a task done from the alert needs the contact it belongs to.
    const [task] = what === 'task'
      ? await deps.db.query<{ contact_id: string }>('SELECT contact_id FROM contact_tasks WHERE location_id = $1 AND id = $2', [loc, id])
      : []
    return {
      locationId: loc, kind: what === 'task' ? 'task_assigned' : 'assigned',
      // Made fresh each time: giving it back later alerts again, a retry of this one does not.
      eventKey: a.eventKey ?? `assigned:${what}:${id}:${nanoid()}`,
      title: oneLine(`${giver} ${ASSIGNED[what].words}`),
      body: await assignedBody(deps.db, what, loc, id, to),
      target: { screen: what, id, ...(task ? { contactId: task.contact_id } : {}) }, actorId: by, onlyTo: [to],
    }
  })
}

async function giverName(db: Database, by?: string): Promise<string> {
  if (!by) return 'An automation'
  const [actor] = await db.query<{ name: string | null }>('SELECT name FROM operators WHERE id = $1', [by])
  return actor?.name?.trim() || 'Someone'
}

/** Tell the new person once that a batch of contacts is now theirs. */
export async function tellAssignedMany(
  deps: Deps,
  a: { loc: string; count: number; to: string; by?: string },
): Promise<void> {
  await tell(deps, async () => ({
    locationId: a.loc,
    kind: 'assigned',
    eventKey: `assigned:contacts:${nanoid()}`,
    title: oneLine(`${await giverName(deps.db, a.by)} assigned you ${a.count} contacts`),
    body: 'Open your contacts to see them.',
    target: { screen: 'contacts' },
    actorId: a.by,
    onlyTo: [a.to],
  }))
}

async function assignedBody(db: Database, what: Assignable, loc: string, id: string, to: string): Promise<string> {
  const one = async <T>(sql: string) => (await db.query<T & Person>(sql, [loc, id]))[0]
  if (what === 'task') {
    const t = await one<{ title: string; due_at: string | null }>(
      `SELECT t.title, t.due_at, ${PERSON} FROM contact_tasks t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.location_id = $1 AND t.id = $2`,
    )
    if (!t) return ''
    const zone = (await loadSettings(db, [to])).get(to)?.timezone ?? DEFAULT_TIMEZONE
    return join(t.title, who(t), t.due_at && `Due ${whenText(t.due_at, zone)}`)
  }
  if (what === 'appointment') {
    const a = await one<{ title: string; starts_at: string; timezone: string | null }>(
      `SELECT a.title, a.starts_at, k.timezone, ${PERSON} FROM appointments a
         LEFT JOIN calendars k ON k.id = a.calendar_id LEFT JOIN contacts c ON c.id = a.contact_id
        WHERE a.location_id = $1 AND a.id = $2`,
    )
    if (!a) return ''
    const zone = (await loadSettings(db, [to])).get(to)?.timezone ?? a.timezone ?? DEFAULT_TIMEZONE
    return join(a.title, who(a), whenText(a.starts_at, zone))
  }
  if (what === 'deal') {
    const d = await one<{ name: string; value_cents: number | string | null }>(
      `SELECT o.name, o.value_cents, ${PERSON} FROM opportunities o LEFT JOIN contacts c ON c.id = o.contact_id WHERE o.location_id = $1 AND o.id = $2`,
    )
    return d ? join(d.name, d.p_name || reach(d), money(d.value_cents)) : ''
  }
  const p = await one<object>(
    what === 'contact'
      ? `SELECT ${PERSON} FROM contacts c WHERE c.location_id = $1 AND c.id = $2`
      : `SELECT ${PERSON} FROM conversations v LEFT JOIN contacts c ON c.id = v.contact_id WHERE v.location_id = $1 AND v.id = $2`,
  )
  if (!p) return ''
  return p.p_name ? join(p.p_name, reach(p)) : who(p)
}

interface Slot { starts_at: string | Date; status: string }

/** The team hears about a moved or cancelled appointment. Confirming or finishing one is not news. */
export async function tellBookingChanged(
  deps: Deps, a: { loc: string; id: string; before: Slot | undefined; after: Slot; by: string; /** Later visits of the same repeat cancelled with it. */ later?: number },
): Promise<void> {
  const { loc, id, before, after, by, later } = a
  if (!before) return
  const cancelled = after.status === 'cancelled' && before.status !== 'cancelled'
  const moved = after.status !== 'cancelled' && +new Date(after.starts_at) !== +new Date(before.starts_at)
  if (!cancelled && !moved) return
  await tell(deps, async () => {
    const [row] = await deps.db.query<{ title: string; timezone: string | null; assignee: string | null } & Person>(
      `SELECT a.title, a.assignee, k.timezone, ${PERSON} FROM appointments a
         LEFT JOIN calendars k ON k.id = a.calendar_id LEFT JOIN contacts c ON c.id = a.contact_id
        WHERE a.location_id = $1 AND a.id = $2`, [loc, id],
    )
    if (!row) return null
    const zone = row.timezone ?? DEFAULT_TIMEZONE
    const name = row.p_name || reach(row)
    const at = cancelled ? before.starts_at : after.starts_at
    return {
      locationId: loc, kind: 'booking_changed', eventKey: `booking_changed:${id}:${nanoid()}`,
      title: oneLine(`${cancelled ? 'Cancelled' : 'Moved'}: ${name || row.title}`),
      body: join(name && row.title, `${cancelled ? 'Was' : 'Now'} ${whenText(at, zone)}${later ? ` and ${later} later ${later === 1 ? 'visit' : 'visits'}` : ''}`),
      time: { at: new Date(at).toISOString(), timezone: zone },
      target: { screen: 'appointment', id }, assigneeId: row.assignee ?? row.p_owner, actorId: by,
    }
  })
}

export interface NewReview {
  id: string; contact_id: string | null; rating: number; body: string | null; reviewer_name: string | null
}

/** A first import can bring in years of reviews, so more than one is told as one alert. */
export async function tellReviews(deps: Deps, loc: string, reviews: NewReview[], actorId?: string): Promise<void> {
  if (reviews.length <= 1) {
    if (reviews[0]) await tellReview(deps, loc, reviews[0], actorId)
    return
  }
  const lowest = Math.min(...reviews.map((r) => r.rating))
  await tell(deps, async () => ({
    locationId: loc, kind: 'review', eventKey: `reviews:${nanoid()}`,
    title: `${reviews.length} new reviews`, body: `Lowest is ${lowest} ${lowest === 1 ? 'star' : 'stars'}`,
    target: { screen: 'reviews' }, actorId,
  }))
}

/** For something the team must hear about that starts no automation, worded the same as when it does. */
export async function tellEvent(deps: Deps, event: WorkflowEvent): Promise<void> {
  await tell(deps, () => alertForEvent(deps.db, event))
}

export async function tellReview(
  deps: Deps, loc: string,
  review: NewReview, actorId?: string,
): Promise<void> {
  await tell(deps, async () => {
    const [person] = review.contact_id
      ? await deps.db.query<Person>(`SELECT ${PERSON} FROM contacts c WHERE c.location_id = $1 AND c.id = $2`, [loc, review.contact_id])
      : []
    return {
      locationId: loc, kind: 'review', eventKey: `review:${review.id}`,
      title: oneLine(`${review.rating} star review from ${review.reviewer_name || (person ? who(person) : 'a customer')}`),
      body: oneLine(review.body) || 'They left no comment',
      target: { screen: 'reviews' }, assigneeId: person?.p_owner, actorId,
    }
  })
}

export async function tellDraftWaiting(
  deps: Deps, loc: string, draft: { id: string; conversation_id: string; draft_text: string },
): Promise<void> {
  await tell(deps, async () => {
    const [v] = await deps.db.query<{ assignee: string | null } & Person>(
      `SELECT v.assignee, ${PERSON} FROM conversations v LEFT JOIN contacts c ON c.id = v.contact_id WHERE v.location_id = $1 AND v.id = $2`,
      [loc, draft.conversation_id],
    )
    if (!v) return null
    return {
      locationId: loc, kind: 'draft_waiting', eventKey: `draft:${draft.id}`,
      title: oneLine(`Reply ready for ${who(v)}`), body: oneLine(draft.draft_text),
      target: { screen: 'conversation', id: draft.conversation_id, draftId: draft.id }, assigneeId: v.assignee ?? v.p_owner,
    }
  })
}

/** An automation's "Alert the team" step. `only` names one person; without it the whole team hears,
 *  less anyone who asked for just their own contacts. */
export async function tellTeam(
  deps: Deps,
  a: {
    loc: string; contact: { id: string; name: string | null } | null; body: string
    only: string | null; contactOwner: string | null; eventKey: string
  },
): Promise<void> {
  const { loc, contact, only } = a
  await tell(deps, async () => ({
    locationId: loc, kind: 'team_alert', eventKey: a.eventKey,
    title: oneLine(contact?.name?.trim() || 'Automation alert'),
    body: oneLine(a.body),
    target: contact ? { screen: 'contact', id: contact.id } : { screen: 'notifications', id: a.eventKey },
    ...(only ? { onlyTo: [only] } : { assigneeId: a.contactOwner }),
  }))
}
