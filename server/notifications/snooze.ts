import type { Database } from '../db/database'
import { type DeliverDeps, sendWaiting } from './deliver'
import type { AlertKind, AlertTarget } from './kinds'

/** Asks for one of this person's own alerts again in an hour. False when it is not theirs. */
export async function snooze(db: Database, operatorId: string, id: string): Promise<boolean> {
  const rows = await db.query(
    "UPDATE notifications SET remind_at = now() + interval '1 hour' WHERE id = $1 AND operator_id = $2 RETURNING id",
    [id, operatorId],
  )
  return rows.length > 0
}

/** Sends the alerts whose hour is up. The person asked for these, so quiet hours do not hold them. */
export async function sendSnoozed(deps: DeliverDeps): Promise<void> {
  const { db } = deps
  const due = await db.query<{
    id: string; location_id: string; kind: AlertKind; event_key: string; title: string; target: AlertTarget
  }>(
    `SELECT id, location_id, kind, event_key, title, target FROM notifications n
      WHERE remind_at <= $1
        AND EXISTS (SELECT 1 FROM operator_locations o WHERE o.operator_id = n.operator_id AND o.location_id = n.location_id)
      ORDER BY remind_at`,
    [deps.now?.() ?? new Date()],
  )
  let failure: unknown
  for (const { id, location_id, kind, event_key, title, target } of due) {
    await db.query("UPDATE notifications SET push_state = 'waiting', read_at = NULL WHERE id = $1", [id])
    try {
      await sendWaiting(deps, { locationId: location_id, kind, eventKey: event_key, title, target })
    } catch (error) {
      failure ??= error
      continue
    }
    // Last, so one that could not go out is tried again on the next run.
    await db.query('UPDATE notifications SET remind_at = NULL WHERE id = $1', [id])
  }
  if (failure) throw failure
}
