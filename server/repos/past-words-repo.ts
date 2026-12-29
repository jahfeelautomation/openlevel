import { LocationScopedRepo } from './base-repo'
import { BODY, WAS_SAID } from './said'

/** Something said or written down about a contact. */
export interface PastWords {
  source: 'Text' | 'Email' | 'Message' | 'Call' | 'Voicemail' | 'Note'
  /** 'us' when only the business said it, so it can be read but never quoted. */
  by: 'customer' | 'us' | 'note' | 'call'
  words: string
  at: string
}

/** What was said and noted about one contact before today (workflows/find-fields/CONTEXT.md). */
export class PastWordsRepo extends LocationScopedRepo {
  /** What the contact's own fields hold now, or null when the contact is not here. */
  async fieldValues(contactId: string): Promise<Record<string, unknown> | null> {
    const [row] = await this.db.query<{ custom_fields: Record<string, unknown> | null }>(
      'SELECT custom_fields FROM contacts WHERE location_id = $1 AND id = $2 AND merged_into IS NULL',
      [this.locationId, contactId],
    )
    return row ? (row.custom_fields ?? {}) : null
  }

  /** The latest 100 messages, 10 calls and 20 notes, newest first. A call's summary is not its words, so it is not read. */
  latest(contactId: string): Promise<PastWords[]> {
    return this.db.query<PastWords>(
      `SELECT * FROM (
         (SELECT CASE m.channel WHEN 'sms' THEN 'Text' WHEN 'email' THEN 'Email' ELSE 'Message' END AS source,
                 CASE m.direction WHEN 'inbound' THEN 'customer' ELSE 'us' END AS by, left(${BODY}, 2000) AS words, m.created_at AS at
            FROM messages m WHERE m.location_id = $1 AND m.contact_id = $2 AND ${WAS_SAID}
           ORDER BY m.created_at DESC, m.id LIMIT 100)
         UNION ALL
         (SELECT CASE status WHEN 'voicemail' THEN 'Voicemail' ELSE 'Call' END, 'call', right(btrim(transcript), 6000), created_at
            FROM calls WHERE location_id = $1 AND contact_id = $2 AND btrim(COALESCE(transcript, '')) <> ''
           ORDER BY created_at DESC, id LIMIT 10)
         UNION ALL
         (SELECT 'Note', 'note', left(btrim(body), 2000), created_at
            FROM contact_notes WHERE location_id = $1 AND contact_id = $2 AND btrim(body) <> ''
           ORDER BY created_at DESC, id LIMIT 20)
       ) said ORDER BY at DESC`,
      [this.locationId, contactId],
    )
  }
}
