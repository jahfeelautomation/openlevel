import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'
import type { NewRecipient } from './campaign-recipients-repo'

/** Continue is allowed only after this long with no activity. */
const STOPPED = "status='sending' AND updated_at < now() - interval '2 minutes'"

export interface Campaign {
  id: string
  location_id: string
  name: string
  channel: string
  subject: string | null
  body: string
  audience_tag: string | null
  /** A saved contact list as the audience (workflows/contact-lists). Never with audience_tag. */
  audience_list_id: string | null
  status: string
  recipient_count: number
  sent_count: number
  created_at: string
  updated_at: string
  sent_at: string | null
  /** The send stopped partway, so a person may continue it. Only on reads. */
  can_continue?: boolean
}

export interface CampaignInput {
  name: string
  channel?: string
  subject?: string | null
  body: string
  audienceTag?: string | null
  audienceListId?: string | null
}

export class CampaignsRepo extends LocationScopedRepo {
  list(): Promise<Campaign[]> {
    return this.scopedSelect<Campaign>(
      `SELECT *, (${STOPPED}) AS can_continue FROM campaigns ORDER BY created_at DESC`,
    )
  }

  async get(id: string): Promise<Campaign | undefined> {
    const rows = await this.scopedSelect<Campaign>(
      `SELECT *, (${STOPPED}) AS can_continue FROM campaigns WHERE id=$2`,
      [id],
    )
    return rows[0]
  }

  async create(input: CampaignInput): Promise<Campaign> {
    const id = nanoid()
    const rows = await this.scopedWrite<Campaign>(
      `INSERT INTO campaigns (id, location_id, name, channel, subject, body, audience_tag, audience_list_id)
       VALUES ($2,$1,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id, input.name, input.channel ?? 'sms', input.subject ?? null, input.body, input.audienceTag ?? null, input.audienceListId ?? null],
    )
    return rows[0]!
  }

  /**
   * Claim a draft and save all its recipients in one statement. Only one request
   * can win. A crash leaves either an untouched draft or every recipient saved.
   */
  async start(id: string, recipients: NewRecipient[]): Promise<Campaign | undefined> {
    const rows = await this.scopedWrite<Campaign>(
      `WITH claimed AS (
         UPDATE campaigns SET status='sending', recipient_count=$3, updated_at=now()
          WHERE location_id=$1 AND id=$2 AND status='draft' RETURNING *
       ), saved AS (
         INSERT INTO campaign_recipients (id, location_id, campaign_id, contact_id, status, detail, address, send_key)
         SELECT r.id, c.location_id, c.id, r."contactId", r.status, r.detail, r.address, r."sendKey"
           FROM claimed c, jsonb_to_recordset($4::jsonb)
             AS r(id text, "contactId" text, status text, detail text, address text, "sendKey" text)
       )
       SELECT * FROM claimed`,
      [id, recipients.length, JSON.stringify(recipients.map((r) => ({ ...r, id: nanoid() })))],
    )
    return rows[0]
  }

  /**
   * Take over a campaign that stopped partway. Only one request can win. Anyone
   * left as `sending` may have been messaged, so they become `uncertain`.
   */
  async takeOver(id: string): Promise<Campaign | undefined> {
    const rows = await this.scopedWrite<Campaign>(
      `WITH claimed AS (
         UPDATE campaigns SET updated_at=now() WHERE location_id=$1 AND id=$2 AND ${STOPPED} RETURNING *
       ), unsure AS (
         UPDATE campaign_recipients SET status='uncertain', detail='sending stopped before the result was saved'
          WHERE location_id=$1 AND campaign_id IN (SELECT id FROM claimed) AND status='sending'
       )
       SELECT * FROM claimed`,
      [id],
    )
    return rows[0]
  }

  /** Mark a campaign sent once every recipient has a result. Counts come from their rows. */
  async finish(id: string): Promise<Campaign | undefined> {
    const rows = await this.scopedWrite<Campaign>(
      `UPDATE campaigns SET status='sent', sent_at=now(), updated_at=now(),
              sent_count=(SELECT count(*) FROM campaign_recipients
                           WHERE location_id=$1 AND campaign_id=$2 AND status='sent')
        WHERE location_id=$1 AND id=$2 AND status='sending'
          AND NOT EXISTS (SELECT 1 FROM campaign_recipients
                           WHERE location_id=$1 AND campaign_id=$2 AND status IN ('waiting','sending'))
        RETURNING *`,
      [id],
    )
    return rows[0]
  }

  /** Record a campaign that already went out, such as sample data. Real sends use start and finish. */
  async markSent(id: string, recipientCount: number, sentCount: number): Promise<Campaign | undefined> {
    const rows = await this.scopedWrite<Campaign>(
      `UPDATE campaigns
         SET status='sent', recipient_count=$2, sent_count=$3, sent_at=now(), updated_at=now()
       WHERE location_id=$1 AND id=$4 RETURNING *`,
      [recipientCount, sentCount, id],
    )
    return rows[0]
  }
}
