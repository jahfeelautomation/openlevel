import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'

export type OptOutChannel = 'sms' | 'email'

/** One phone number or email address that must not get marketing messages from this location. */
export interface OptOut {
  channel: OptOutChannel
  address: string
  /** 'keyword' = the customer texted STOP; 'link' = the customer used an email's unsubscribe link;
   *  'person' = someone on the team marked it. */
  source: 'keyword' | 'link' | 'person'
  created_at: string
}

/** Who changed it: the customer (by a STOP or START text, or an unsubscribe link), or a person on the team. */
export type OptOutBy = { type: 'contact'; via: 'keyword' | 'link' } | { type: 'person'; operatorId: string }

const actor = (by: OptOutBy): [string, string | null] =>
  by.type === 'person' ? ['person', by.operatorId] : ['contact', null]

/**
 * Text and email opt-outs (workflows/opt-outs/CONTEXT.md). An opt-out follows the normalized phone number
 * or email, not the contact. Each change and its activity row are saved in one statement, and a change
 * that changes nothing adds no row.
 *
 * A customer's STOP or START text is saved by MessagesRepo.insertInbound (`textOptChange`) instead, in the
 * same statement as the message, with the same rules as optOut/optIn below. Change both together.
 */
export class OptOutsRepo extends LocationScopedRepo {
  /**
   * Opt an address out. A customer's STOP or unsubscribe takes over an opt-out a person made, so only the
   * customer can undo it. Returns true when something changed.
   */
  async optOut(channel: OptOutChannel, address: string, contactId: string | null, by: OptOutBy): Promise<boolean> {
    const source = by.type === 'contact' ? by.via : 'person'
    const [actorType, operatorId] = actor(by)
    const rows = await this.scopedWrite<OptOut>(
      `WITH saved AS (
         INSERT INTO opt_outs (location_id, channel, address, source, operator_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (location_id, channel, address) DO UPDATE
           SET source = EXCLUDED.source, operator_id = EXCLUDED.operator_id
           WHERE EXCLUDED.source <> 'person' AND opt_outs.source = 'person'
         RETURNING *
       ), logged AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, payload, actor_type, actor_id)
         SELECT $6, $1, $7::text, 'opted_out',
                jsonb_build_object('channel', $2::text, 'address', $3::text, 'source', $4::text), $8, $5
           FROM saved WHERE $7::text IS NOT NULL
       )
       SELECT * FROM saved`,
      [channel, address, source, operatorId, nanoid(), contactId, actorType],
    )
    return rows.length > 0
  }

  /**
   * Opt an address back in. `onlyIfPerson` lets a person undo only an opt-out a person made.
   * Returns 'done', 'none' (nothing to undo) or 'customer' (the customer made it; a person cannot undo it).
   */
  async optIn(
    channel: OptOutChannel,
    address: string,
    contactId: string | null,
    by: OptOutBy,
  ): Promise<'done' | 'none' | 'customer'> {
    const [actorType, operatorId] = actor(by)
    const rows = await this.scopedWrite<OptOut>(
      `WITH gone AS (
         DELETE FROM opt_outs
          WHERE location_id = $1 AND channel = $2 AND address = $3 AND ($4::boolean OR source = 'person')
         RETURNING *
       ), logged AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, payload, actor_type, actor_id)
         SELECT $5, $1, $6::text, 'opted_in',
                jsonb_build_object('channel', $2::text, 'address', $3::text, 'source', gone.source), $7, $8
           FROM gone WHERE $6::text IS NOT NULL
       )
       SELECT * FROM gone`,
      [channel, address, by.type === 'contact', nanoid(), contactId, actorType, operatorId],
    )
    if (rows.length > 0) return 'done'
    return (await this.find(channel, address)) ? 'customer' : 'none'
  }

  async find(channel: OptOutChannel, address: string): Promise<OptOut | undefined> {
    const rows = await this.scopedSelect<OptOut>(
      'SELECT channel, address, source, created_at FROM opt_outs WHERE channel = $2 AND address = $3',
      [channel, address],
    )
    return rows[0]
  }

  /** The opt-outs for any of these phone numbers and email addresses. */
  listFor(phones: string[], emails: string[]): Promise<OptOut[]> {
    return this.scopedSelect<OptOut>(
      `SELECT channel, address, source, created_at FROM opt_outs
        WHERE ((channel = 'sms' AND address = ANY($2::text[])) OR (channel = 'email' AND address = ANY($3::text[])))
        ORDER BY created_at`,
      [phones, emails],
    )
  }

  /** Every opted-out address on one channel, for planning a campaign. */
  async addresses(channel: OptOutChannel): Promise<Set<string>> {
    const rows = await this.scopedSelect<{ address: string }>('SELECT address FROM opt_outs WHERE channel = $2', [channel])
    return new Set(rows.map((r) => r.address))
  }
}
