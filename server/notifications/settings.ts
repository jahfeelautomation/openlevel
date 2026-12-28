import type { Database } from '../db/database'
import type { AlertKind } from './kinds'

/** One person's choices. Anything not set is on. */
export interface AlertSettings {
  timezone?: string
  /** Only work given to this person. Unassigned work is skipped too. */
  onlyMine?: boolean
  /** Clock times such as 21:00. No buzzing in between; the bell still fills. */
  quiet?: { from: string; to: string } | null
  /** Minutes before an appointment to remind this person. 30 when not set. */
  remindBefore?: number
  /** When the morning summary comes, such as 08:00. */
  summaryAt?: string
  kinds?: Partial<Record<AlertKind, { push?: boolean; bell?: boolean }>>
}

export const DEFAULT_TIMEZONE = 'America/New_York'

export async function loadSettings(db: Database, operatorIds: string[]): Promise<Map<string, AlertSettings>> {
  const rows = await db.query<{ operator_id: string; settings: AlertSettings }>(
    'SELECT operator_id, settings FROM notification_settings WHERE operator_id = ANY($1::text[])',
    [operatorIds],
  )
  return new Map(rows.map((r) => [r.operator_id, r.settings]))
}

/** Keeps the clock of the person's newest phone, without touching their other choices. */
export async function saveTimezone(db: Database, operatorId: string, timezone: string): Promise<void> {
  if (safeTimezone(timezone) !== timezone) return
  await db.query(
    `INSERT INTO notification_settings (operator_id, settings) VALUES ($1, jsonb_build_object('timezone', $2::text))
     ON CONFLICT (operator_id) DO UPDATE SET settings = notification_settings.settings || EXCLUDED.settings, updated_at = now()`,
    [operatorId, timezone],
  )
}

/** Saves all of someone's choices. Their clock stays when the new choices do not name one. */
export async function saveSettings(db: Database, operatorId: string, settings: AlertSettings): Promise<void> {
  await db.query(
    `INSERT INTO notification_settings (operator_id, settings) VALUES ($1, $2)
     ON CONFLICT (operator_id) DO UPDATE SET
       settings = jsonb_strip_nulls(jsonb_build_object('timezone', notification_settings.settings->'timezone'))
                  || EXCLUDED.settings, updated_at = now()`,
    [operatorId, JSON.stringify(settings)],
  )
}

/** The time on the person's own clock, as HH:MM. A bad timezone falls back instead of losing the alert. */
export function clockTime(now: Date, timezone?: string): string {
  return localClock(now, timezone).time
}

export function safeTimezone(timezone = DEFAULT_TIMEZONE): string {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone })
    return timezone
  } catch {
    return DEFAULT_TIMEZONE
  }
}

/** The day (2027-01-05) and time (09:00) on the person's own clock. */
export function localClock(now: Date, timezone?: string): { date: string; time: string } {
  const [date = '', time = ''] = new Intl.DateTimeFormat('sv-SE', {
    timeZone: safeTimezone(timezone), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(now).split(' ')
  return { date, time }
}

export function isQuiet(settings: AlertSettings, now: Date): boolean {
  if (!settings.quiet) return false
  const { from, to } = settings.quiet
  const time = clockTime(now, settings.timezone)
  return from <= to ? time >= from && time < to : time >= from || time < to
}

export function whenText(at: string | Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(at)).replace(/\u202f/g, ' ')
}
