import { type RecapDeps, writeRecap } from '../lib/contact-recap'

/** Long enough before a visit to read on the way, short enough that little changes after it. */
const HOURS_BEFORE = 2
/** One run's worth, so one busy minute cannot hold up every other business. */
const MOST_AT_ONCE = 20

/**
 * Writes the recap of each customer who is about to be seen, so it is waiting on the appointment
 * (workflows/meeting-prep/CONTEXT.md). Runs every minute. A visit is claimed before the AI is asked, so each start time
 * asks at most once. If that one try fails, the button on the card still works.
 */
export async function prepareMeetings(deps: RecapDeps & { now?: () => Date }): Promise<void> {
  const now = deps.now?.() ?? new Date()
  const visits = await deps.db.query<{ location_id: string; contact_id: string }>(
    `UPDATE appointments SET prepared_for = starts_at
      WHERE id IN (
        SELECT id FROM appointments
         WHERE status IN ('scheduled','confirmed') AND contact_id IS NOT NULL
           AND starts_at > $1::timestamptz AND starts_at <= $1::timestamptz + make_interval(hours => $2::int)
           AND prepared_for IS DISTINCT FROM starts_at
         ORDER BY starts_at LIMIT $3::int
         FOR UPDATE SKIP LOCKED)
      RETURNING location_id, contact_id`,
    [now, HOURS_BEFORE, MOST_AT_ONCE],
  )
  for (const visit of visits) {
    // One customer failing must not cost the others their recap.
    await writeRecap(deps, visit.location_id, visit.contact_id).catch((err) =>
      console.error('meeting prep failed', err instanceof Error ? err.message : 'unknown error'),
    )
  }
}
