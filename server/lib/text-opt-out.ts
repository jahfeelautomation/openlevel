import type { Database } from '../db/database'

/** What a person sees when a text is refused because the customer texted STOP. */
export const TEXTS_BLOCKED =
  'This person texted STOP, so nothing can be texted to them. Only they can opt back in, by texting START.'

/**
 * True when any of this contact's phone numbers is opted out of texts in this location. Every text path checks it
 * before sending: team replies, approved drafts, the assistant and autonomous replies.
 * Contract: workflows/opt-outs/CONTEXT.md
 */
export async function textsBlocked(db: Database, locationId: string, contactId: string | null): Promise<boolean> {
  if (!contactId) return false
  // Every way a phone is saved normalizes it (contact-match.ts), so the stored numbers compare as they are.
  const hit = await db.query<{ one: number }>(
    `SELECT 1 AS one
       FROM contacts c
       JOIN opt_outs o ON o.location_id = c.location_id AND o.channel = 'sms' AND o.address = ANY(c.phones)
      WHERE c.location_id = $1 AND c.id = $2
      LIMIT 1`,
    [locationId, contactId],
  )
  return hit.length > 0
}
