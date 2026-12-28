import type { Database } from '../db/database'
import { type Alert, type DeliverDeps, deliverAlert } from './deliver'
import { PERSON, type Person, join, who } from './from-event'
import { type AlertSettings, DEFAULT_TIMEZONE, localClock, safeTimezone } from './settings'

/** The web app saves a day with no time as noon UTC (dateInputToISO). */
const DAY_ONLY = `to_char(t.due_at AT TIME ZONE 'UTC', 'HH24:MI:SS') = '12:00:00'`
const DAY_TASKS_AT = '09:00'
const SUMMARY_AT = '08:00'
/** After a restart, a summary this late is no longer useful. */
const SUMMARY_WINDOW_MINUTES = 180

interface Member {
  operator_id: string
  location_id: string
  location_name: string
  settings: AlertSettings | null
}

/** Alerts that come from the clock: appointments coming up, tasks due and the morning summary.
 *  Runs every minute. Each alert has its own key, so running again never repeats one. */
export async function sendReminders(deps: DeliverDeps): Promise<void> {
  const { db } = deps
  const now = deps.now?.() ?? new Date()
  const members = await db.query<Member>(
    `SELECT o.operator_id, o.location_id, l.name AS location_name, s.settings
       FROM operator_locations o
       JOIN locations l ON l.id = o.location_id
       LEFT JOIN notification_settings s ON s.operator_id = o.operator_id
      ORDER BY o.location_id, o.operator_id`,
  )
  let failed: unknown
  for (const m of members) {
    for (const find of [appointments, tasks, summary]) {
      try {
        for (const alert of await find(db, m, m.settings ?? {}, now)) {
          // One alert failing must not hold up the rest. The next run tries it again.
          await deliverAlert({ ...deps, now: () => now }, { ...alert, locationId: m.location_id, onlyTo: [m.operator_id] })
            .catch((err) => (failed ??= err))
        }
      } catch (err) {
        failed ??= err
      }
    }
  }
  if (failed) throw failed
}

type Found = Omit<Alert, 'locationId' | 'onlyTo'>
/** True once this person has the alert and nothing is left to send. */
const done = (kind: string, key: string) =>
  `EXISTS (SELECT 1 FROM notifications n WHERE n.operator_id = $1 AND n.kind = '${kind}' AND n.event_key = ${key} AND n.push_state <> 'waiting')`

async function appointments(db: Database, m: Member, choice: AlertSettings, now: Date): Promise<Found[]> {
  const key = `'reminder:' || a.id || ':' || extract(epoch FROM a.starts_at)::bigint`
  const rows = await db.query<{ id: string; key: string; title: string; starts_at: string; timezone: string; location_text: string | null; contact_id: string | null } & Person>(
    `SELECT a.id, ${key} AS key, a.title, a.starts_at, a.location_text, a.contact_id, k.timezone, ${PERSON}
       FROM appointments a
       JOIN calendars k ON k.location_id = a.location_id AND k.id = a.calendar_id
       LEFT JOIN contacts c ON c.location_id = a.location_id AND c.id = a.contact_id
      WHERE a.location_id = $2 AND a.status IN ('scheduled','confirmed')
        AND a.starts_at > $3::timestamptz AND a.starts_at <= $3::timestamptz + make_interval(mins => $4::int)
        AND ($5::boolean IS NOT TRUE OR COALESCE(a.assignee, c.owner_id) = $1)
        AND NOT ${done('booking_reminder', key)}
      ORDER BY a.starts_at, a.id`,
    [m.operator_id, m.location_id, now, choice.remindBefore ?? 30, choice.onlyMine ?? false],
  )
  return rows.map((a) => {
    const time = new Intl.DateTimeFormat('en-US', { timeZone: safeTimezone(choice.timezone ?? a.timezone), hour: 'numeric', minute: '2-digit' })
      .format(new Date(a.starts_at)).replace(/\u202f/g, ' ')
    return {
      kind: 'booking_reminder', eventKey: a.key, target: { screen: 'appointment', id: a.id },
      title: `${a.contact_id ? who(a) : a.title} at ${time}`,
      body: join(a.contact_id ? a.title : null, a.location_text),
    }
  })
}

async function tasks(db: Database, m: Member, choice: AlertSettings, now: Date): Promise<Found[]> {
  const today = localClock(now, choice.timezone)
  const key = `'due:' || t.id || ':' || extract(epoch FROM t.due_at)::bigint`
  const rows = await db.query<{ id: string; contact_id: string; key: string; title: string; day_only: boolean } & Person>(
    `SELECT t.id, t.contact_id, ${key} AS key, t.title, ${DAY_ONLY} AS day_only, ${PERSON}
       FROM contact_tasks t
       LEFT JOIN contacts c ON c.location_id = t.location_id AND c.id = t.contact_id
      WHERE t.location_id = $2 AND t.completed_at IS NULL
        AND (t.assignee = $1 OR (t.assignee IS NULL AND $6::boolean IS NOT TRUE))
        AND CASE WHEN ${DAY_ONLY} THEN $5::boolean AND (t.due_at AT TIME ZONE 'UTC')::date = $4::date
                 ELSE t.due_at <= $3::timestamptz AND t.due_at > $3::timestamptz - interval '12 hours' END
        AND NOT ${done('task_due', key)}
      ORDER BY t.due_at, t.id`,
    [m.operator_id, m.location_id, now, today.date, today.time >= DAY_TASKS_AT, choice.onlyMine ?? false],
  )
  return rows.map((t) => ({
    kind: 'task_due', eventKey: t.key, target: { screen: 'task', id: t.id, contactId: t.contact_id },
    title: t.day_only ? 'Task due today' : 'Task due now',
    body: join(t.title, t.p_name),
  }))
}

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))

async function summary(db: Database, m: Member, choice: AlertSettings, now: Date): Promise<Found[]> {
  const { date, time } = localClock(now, choice.timezone)
  const late = minutes(time) - minutes(choice.summaryAt ?? SUMMARY_AT)
  if (late < 0 || late >= SUMMARY_WINDOW_MINUTES) return []
  const eventKey = `daily:${m.location_id}:${date}`
  const taskDay = `(CASE WHEN ${DAY_ONLY} THEN t.due_at AT TIME ZONE 'UTC' ELSE t.due_at AT TIME ZONE $4 END)::date`
  const [n] = await db.query<{ visits: number; due: number; overdue: number; waiting: number }>(
    `SELECT
       (SELECT count(*)::int FROM appointments a
          LEFT JOIN contacts c ON c.location_id = a.location_id AND c.id = a.contact_id
         WHERE a.location_id = $2 AND a.status IN ('scheduled','confirmed') AND (a.starts_at AT TIME ZONE $4)::date = $3::date
           AND ($5::boolean IS NOT TRUE OR COALESCE(a.assignee, c.owner_id) = $1)) AS visits,
       t.due, t.overdue,
       (SELECT count(*)::int FROM conversations v
          JOIN messages i ON i.location_id = v.location_id AND i.id = v.latest_inbound_id
         WHERE v.location_id = $2 AND v.status = 'open' AND ($5::boolean IS NOT TRUE OR v.assignee = $1)
           AND NOT EXISTS (SELECT 1 FROM messages o WHERE o.location_id = v.location_id AND o.conversation_id = v.id
                             AND o.direction = 'outbound' AND o.status = 'sent' AND o.created_at >= i.created_at)) AS waiting
     FROM (SELECT count(*) FILTER (WHERE ${taskDay} = $3::date)::int AS due, count(*) FILTER (WHERE ${taskDay} < $3::date)::int AS overdue
             FROM contact_tasks t
            WHERE t.location_id = $2 AND t.completed_at IS NULL
              AND (t.assignee = $1 OR (t.assignee IS NULL AND $5::boolean IS NOT TRUE))) t
     WHERE NOT ${done('daily_summary', '$6')}`,
    [m.operator_id, m.location_id, date, safeTimezone(choice.timezone ?? DEFAULT_TIMEZONE), choice.onlyMine ?? false, eventKey],
  )
  if (!n) return []
  const count = (many: number, one: string, more = `${one}s`) => (many ? `${many} ${many === 1 ? one : more}` : null)
  const body = join(
    count(n.visits, 'appointment'), count(n.due, 'task due', 'tasks due'),
    count(n.overdue, 'overdue', 'overdue'), count(n.waiting, 'waiting for a reply', 'waiting for a reply'),
  )
  return body ? [{ kind: 'daily_summary', eventKey, target: { screen: 'today' }, title: `Today at ${m.location_name}`, body }] : []
}
