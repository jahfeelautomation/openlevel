import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'

export interface CampaignRecipient {
  id: string
  location_id: string
  campaign_id: string
  contact_id: string | null
  status: string
  /** The address or number used. Null for skipped recipients and older rows. */
  address: string | null
  /** Why someone was skipped, refused or not confirmed. */
  detail: string | null
  created_at: string
}

export type RecipientStatus = 'waiting' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'skipped'
export type DeliveryCounts = Record<RecipientStatus, number>

/** A recipient to save when a campaign starts. */
export type NewRecipient =
  | { contactId: string; status: 'waiting'; address: string; sendKey: string }
  | { contactId: string; status: 'skipped'; detail: string }

export const noDelivery = (): DeliveryCounts => ({
  waiting: 0,
  sending: 0,
  sent: 0,
  failed: 0,
  uncertain: 0,
  skipped: 0,
})

export class CampaignRecipientsRepo extends LocationScopedRepo {
  /**
   * Insert one recipient row per contact in a single multi-row INSERT. Every row
   * reuses $1 (location) and $2 (campaign); each contact contributes an id + a
   * contact_id placeholder. status falls back to the column default ('sent').
   */
  async bulkInsert(campaignId: string, contactIds: string[]): Promise<CampaignRecipient[]> {
    if (contactIds.length === 0) return []
    const extra: unknown[] = [campaignId]
    const groups: string[] = []
    contactIds.forEach((cid, i) => {
      const idIdx = 3 + i * 2 // $3, $5, $7, ...
      const contactIdx = 4 + i * 2 // $4, $6, $8, ...
      extra.push(nanoid(), cid)
      groups.push(`($${idIdx},$1,$2,$${contactIdx})`)
    })
    return this.scopedWrite<CampaignRecipient>(
      `INSERT INTO campaign_recipients (id, location_id, campaign_id, contact_id)
       VALUES ${groups.join(',')} RETURNING *`,
      extra,
    )
  }

  /**
   * Move one recipient to its next status. Returns false if it was not in the
   * expected status, so only one request can take a recipient. This also marks
   * the campaign as active, which holds off Continue.
   */
  async move(id: string, from: RecipientStatus, to: RecipientStatus, detail: string | null = null): Promise<boolean> {
    const rows = await this.scopedWrite(
      `WITH moved AS (
         UPDATE campaign_recipients SET status=$4, detail=$5
          WHERE location_id=$1 AND id=$2 AND status=$3 RETURNING id, campaign_id
       ), active AS (
         UPDATE campaigns SET updated_at=now() WHERE location_id=$1 AND id IN (SELECT campaign_id FROM moved)
       )
       SELECT id FROM moved`,
      [id, from, to, detail],
    )
    return rows.length > 0
  }

  listWaiting(campaignId: string): Promise<CampaignRecipient[]> {
    return this.scopedSelect<CampaignRecipient>(
      "SELECT * FROM campaign_recipients WHERE campaign_id=$2 AND status='waiting' ORDER BY id",
      [campaignId],
    )
  }

  /** How many recipients each campaign has in each status, for the whole location. */
  async countsByCampaign(): Promise<Map<string, DeliveryCounts>> {
    const rows = await this.scopedSelect<{ campaign_id: string; status: RecipientStatus; n: number }>(
      'SELECT campaign_id, status, count(*)::int AS n FROM campaign_recipients GROUP BY campaign_id, status',
    )
    const counts = new Map<string, DeliveryCounts>()
    for (const r of rows) {
      const c = counts.get(r.campaign_id) ?? noDelivery()
      c[r.status] = r.n
      counts.set(r.campaign_id, c)
    }
    return counts
  }

  listByCampaign(campaignId: string): Promise<CampaignRecipient[]> {
    return this.scopedSelect<CampaignRecipient>(
      'SELECT * FROM campaign_recipients WHERE campaign_id=$2 ORDER BY created_at',
      [campaignId],
    )
  }
}
