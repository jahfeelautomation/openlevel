import type { Database } from '../db/database'
import type { AlertKind } from './kinds'

/** One person's choices. Anything not set is on. */
export interface AlertSettings {
  timezone?: string
  /** Only work given to this person. Unassigned work is skipped too. */
  onlyMine?: boolean
  /** Clock times such as 21:00. No buzzing in between; the bell still fills. */
  quiet?: { from: string; to: string } | null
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

export async function saveSettings(db: Database, operatorId: string, settings: AlertSettings): Promise<void> {
  await db.query(
    `INSERT INTO notification_settings (operator_id, settings) VALUES ($1, $2)
     ON CONFLICT (operator_id) DO UPDATE SET settings = EXCLUDED.settings, updated_at = now()`,
    [operatorId, JSON.stringify(settings)],
  )
}

/** The time on the person's own clock, as HH:MM. A bad timezone falls back instead of losing the alert. */
export function clockTime(now: Date, timezone = DEFAULT_TIMEZONE): string {
  const read = (timeZone: string) =>
    new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now)
  try {
    return read(timezone)
  } catch {
    return read(DEFAULT_TIMEZONE)
  }
}

export function isQuiet(settings: AlertSettings, now: Date): boolean {
  if (!settings.quiet) return false
  const { from, to } = settings.quiet
  const time = clockTime(now, settings.timezone)
  return from <= to ? time >= from && time < to : time >= from || time < to
}
