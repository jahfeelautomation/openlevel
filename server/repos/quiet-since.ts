import { GOT_THROUGH } from './said'

/** An open deal with no contact for this many days is quiet. */
export const QUIET_DAYS = 7

/**
 * When the customer of deal `t` was last in touch, or null when the deal is not quiet. Contact is a message that got
 * through and was not automatic, a call that connected, a voicemail, or a visit that happened. Before any contact it
 * counts from the day the deal was added. A visit on the books or an open task due later means somebody has a plan.
 * Contract: workflows/quiet-deals/CONTEXT.md
 */
export const QUIET_SINCE = `(SELECT last.at FROM (SELECT GREATEST(
    t.created_at,
    (SELECT max(m.created_at) FROM messages m WHERE m.location_id = t.location_id AND m.contact_id = t.contact_id
        AND ${GOT_THROUGH} AND COALESCE(m.author_type, '') NOT IN ('automation', 'system')),
    (SELECT max(k.created_at) FROM calls k WHERE k.location_id = t.location_id AND k.contact_id = t.contact_id
        AND k.status IN ('completed', 'voicemail')),
    (SELECT max(a.starts_at) FROM appointments a WHERE a.location_id = t.location_id AND a.contact_id = t.contact_id
        AND a.starts_at <= now() AND a.status NOT IN ('cancelled', 'no_show'))
  ) AS at) last
  WHERE t.status = 'open' AND t.contact_id IS NOT NULL AND last.at < now() - interval '${QUIET_DAYS} days'
    AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.location_id = t.location_id AND a.contact_id = t.contact_id
        AND a.starts_at > now() AND a.status NOT IN ('cancelled', 'no_show'))
    AND NOT EXISTS (SELECT 1 FROM contact_tasks w WHERE w.location_id = t.location_id AND w.contact_id = t.contact_id
        AND w.completed_at IS NULL AND w.due_at > now()))`
