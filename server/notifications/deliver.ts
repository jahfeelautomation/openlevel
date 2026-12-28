import { randomUUID } from 'node:crypto'
import type { Database } from '../db/database'
import type { PushMessage, PushSender, PushTicket } from './expo-push'
import { ALERT_KINDS, type AlertKind, type AlertTarget, alertStyle } from './kinds'
import { type AlertSettings, isQuiet, loadSettings, safeTimezone, whenText } from './settings'

export interface Alert {
  locationId: string
  kind: AlertKind
  /** Names the thing that happened. The same key never alerts a person twice. */
  eventKey: string
  title: string
  body: string
  /** The time written in the body and the clock it was written for, so each person can read it on their own. */
  time?: { at: string; timezone: string }
  /** The app screen a tap opens. */
  target: AlertTarget
  /** Whose work this is about, for people who only want their own. */
  assigneeId?: string | null
  /** Who did it. People are not alerted about their own actions. */
  actorId?: string | null
  /** Only these people, for example the person a task was given to. */
  onlyTo?: string[]
}

export interface DeliverDeps {
  db: Database
  push: PushSender
  now?: () => Date
}

/** Puts one alert in the bell of everyone who should see it, then buzzes their phones.
 *  Safe to run again: the bell entry is saved first, and only unsent pushes are retried. */
export async function deliverAlert(deps: DeliverDeps, alert: Alert): Promise<void> {
  const { db } = deps
  const now = deps.now?.() ?? new Date()
  const team = await db.query<{ operator_id: string }>(
    'SELECT operator_id FROM operator_locations WHERE location_id = $1',
    [alert.locationId],
  )
  const people = team.map((r) => r.operator_id).filter((id) => {
    if (id === alert.actorId) return false
    return !alert.onlyTo || alert.onlyTo.includes(id)
  })
  const settings = await loadSettings(db, people)

  for (const id of people) {
    const choice: AlertSettings = settings.get(id) ?? {}
    if (choice.onlyMine && !alert.onlyTo && alert.assigneeId !== id) continue
    const inBell = choice.kinds?.[alert.kind]?.bell !== false
    const wantsPush = choice.kinds?.[alert.kind]?.push !== false
    if (!inBell && !wantsPush) continue
    await db.query(
      `INSERT INTO notifications (id, operator_id, location_id, kind, event_key, title, body, target, in_bell, push_state, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (operator_id, kind, event_key) DO NOTHING`,
      [
        randomUUID(), id, alert.locationId, alert.kind, alert.eventKey, alert.title, bodyFor(alert, choice),
        JSON.stringify(alert.target), inBell, wantsPush && !isQuiet(choice, now) ? 'waiting' : 'none', now,
      ],
    )
  }
  await sendWaiting(deps, alert)
}

/** The body with its time on this person's own clock, like the app shows it. */
function bodyFor({ body, time }: Alert, choice: AlertSettings): string {
  if (!time || !choice.timezone) return body
  return body.replace(whenText(time.at, time.timezone), whenText(time.at, safeTimezone(choice.timezone)))
}

/** Buzzes the phones of everyone whose copy of this alert is still waiting to go out. */
export async function sendWaiting(
  { db, push, now }: DeliverDeps,
  alert: Pick<Alert, 'locationId' | 'kind' | 'eventKey' | 'title' | 'target'>,
): Promise<void> {
  // Taken before sending, so a second worker on the same alert finds nothing left to send.
  const taking = await db.query<{ id: string }>(
    `UPDATE notifications SET push_state = 'sent'
      WHERE location_id = $1 AND kind = $2 AND event_key = $3 AND push_state = 'waiting' RETURNING id`,
    [alert.locationId, alert.kind, alert.eventKey],
  )
  if (!taking.length) return
  const ids = taking.map((r) => r.id)
  const rows = await db.query<{ id: string; body: string; token: string; unread: number }>(
    `SELECT n.id, n.body, p.token,
            (SELECT count(*)::int FROM notifications u
              WHERE u.operator_id = n.operator_id AND u.in_bell AND u.read_at IS NULL AND u.cleared_at IS NULL) AS unread
       FROM notifications n
       JOIN push_tokens p ON p.operator_id = n.operator_id
      WHERE n.id = ANY($1::text[])
      ORDER BY p.token`,
    [ids],
  )
  const messages: PushMessage[] = rows.map((r) => ({
    to: r.token,
    title: alert.title,
    body: r.body,
    sound: ALERT_KINDS[alert.kind].sound,
    channelId: alert.kind,
    priority: 'high',
    badge: r.unread,
    ...alertStyle(alert.kind, alert.target, alert.locationId),
    data: { ...alert.target, locationId: alert.locationId, kind: alert.kind, notificationId: r.id },
  }))
  let tickets: PushTicket[] = []
  try {
    if (messages.length) tickets = await push(messages)
  } catch (error) {
    await db.query("UPDATE notifications SET push_state = 'waiting' WHERE id = ANY($1::text[])", [ids])
    throw error
  }
  const gone = tickets.flatMap((t, i) =>
    t.status === 'error' && t.details?.error === 'DeviceNotRegistered' ? [messages[i]!.to] : [],
  )
  if (gone.length) await db.query('DELETE FROM push_tokens WHERE token = ANY($1::text[])', [gone])
  // Kept so receipts.ts can ask later whether each phone really got it.
  const taken = tickets.flatMap((t, i) => (t.status === 'ok' ? [{ id: t.id, token: messages[i]!.to }] : []))
  if (taken.length) {
    await db.query(
      `INSERT INTO push_receipts (ticket_id, token, created_at)
       SELECT id, token, $3 FROM unnest($1::text[], $2::text[]) AS x(id, token) ON CONFLICT DO NOTHING`,
      [taken.map((t) => t.id), taken.map((t) => t.token), now?.() ?? new Date()],
    )
  }
}
