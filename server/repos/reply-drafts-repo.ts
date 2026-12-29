import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'
import { inCharge } from './in-charge'
import type { Message } from './messages-repo'

export interface ReplyDraft {
  id: string
  location_id: string
  conversation_id: string
  inbound_message_id: string
  draft_text: string
  status: 'waiting' | 'approved' | 'rejected' | 'replaced'
  approved_text: string | null
  decided_by: string | null
  decided_at: string | null
  message_id: string | null
  created_at: string
}

export interface ApproveInput {
  conversationId: string
  draftId: string
  text: string
  operatorId: string
}

/** Rules for this table: workflows/reply-approval/CONTEXT.md. */
export class ReplyDraftsRepo extends LocationScopedRepo {
  /**
   * Save a draft, unless a newer customer message arrived while the AI was
   * writing. Only a person can ask for another draft after one was decided.
   */
  async create(
    conversationId: string,
    inboundMessageId: string,
    text: string,
    askedByPerson: boolean,
  ): Promise<ReplyDraft | null> {
    const rows = await this.db.query<ReplyDraft>(
      `INSERT INTO reply_drafts (id, location_id, conversation_id, inbound_message_id, draft_text)
       SELECT $2, c.location_id, c.id, c.latest_inbound_id, $5 FROM conversations c
       WHERE c.location_id = $1 AND c.id = $3 AND c.latest_inbound_id = $4
         AND ($6::boolean OR NOT EXISTS (
           SELECT 1 FROM reply_drafts d WHERE d.location_id = $1 AND d.inbound_message_id = $4
         ))
       ON CONFLICT (location_id, inbound_message_id) WHERE status IN ('waiting','approved') DO NOTHING
       RETURNING *`,
      [this.locationId, nanoid(), conversationId, inboundMessageId, text, askedByPerson],
    )
    return rows[0] ?? null
  }

  /** Every draft for one customer message, newest first. */
  listForInbound(inboundMessageId: string): Promise<ReplyDraft[]> {
    return this.db.query<ReplyDraft>(
      `SELECT * FROM reply_drafts WHERE location_id = $1 AND inbound_message_id = $2
       ORDER BY created_at DESC, id DESC`,
      [this.locationId, inboundMessageId],
    )
  }

  /** Drafts still waiting for a decision, newest first. */
  /**
   * Every current AI reply in this location still waiting on a person, newest first, with who it is for and what
   * they wrote. Outdated drafts (the customer wrote again) are left out. Needs review (design/CONTEXT.md).
   */
  listWaitingEverywhere(): Promise<
    (ReplyDraft & { outdated: boolean; contact_id: string | null; contact_name: string | null; customer_message: string | null; in_charge: string | null })[]
  > {
    return this.db.query(
      `SELECT d.*, false AS outdated, c.contact_id, ct.name AS contact_name, m.body AS customer_message,
              ${inCharge('c', 'c.contact_id', 'c.assignee')}
         FROM reply_drafts d
         JOIN conversations c ON c.location_id = d.location_id AND c.id = d.conversation_id
         LEFT JOIN contacts ct ON ct.location_id = c.location_id AND ct.id = c.contact_id
         LEFT JOIN messages m ON m.location_id = d.location_id AND m.id = d.inbound_message_id
        WHERE d.location_id = $1 AND d.status = 'waiting' AND d.inbound_message_id = c.latest_inbound_id
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT 50`,
      [this.locationId],
    )
  }

  listWaiting(conversationId: string): Promise<(ReplyDraft & { outdated: boolean })[]> {
    return this.db.query<ReplyDraft & { outdated: boolean }>(
      `SELECT d.*, d.inbound_message_id IS DISTINCT FROM c.latest_inbound_id AS outdated
       FROM reply_drafts d JOIN conversations c ON c.location_id = d.location_id AND c.id = d.conversation_id
       WHERE d.location_id = $1 AND d.conversation_id = $2 AND d.status = 'waiting'
       ORDER BY d.created_at DESC, d.id DESC LIMIT 20`,
      [this.locationId, conversationId],
    )
  }

  /**
   * Approve a draft, save its outgoing message as `sending` and replace any
   * other waiting drafts, in one statement.
   * Returns null if the draft is used, rejected, outdated or not in this location.
   *
   * Two steps stop races. FOR UPDATE waits for a customer message being saved,
   * then rechecks latest_inbound_id. If two people approve at once, the second
   * update rechecks `waiting` and changes nothing.
   */
  async approve(input: ApproveInput): Promise<Message | null> {
    const rows = await this.db.query<Message>(
      `WITH conversation AS (
         SELECT id, contact_id, channel, provider, latest_inbound_id FROM conversations
         WHERE location_id = $1 AND id = $2 AND latest_inbound_id = (
           SELECT inbound_message_id FROM reply_drafts
           WHERE location_id = $1 AND conversation_id = $2 AND id = $3
         )
         FOR UPDATE
       ), draft AS (
         UPDATE reply_drafts d
         SET status = 'approved', approved_text = $4, decided_by = $5, decided_at = now(), message_id = $6
         FROM conversation c
         WHERE d.location_id = $1 AND d.id = $3 AND d.conversation_id = c.id
           AND d.inbound_message_id = c.latest_inbound_id AND d.status = 'waiting'
         RETURNING d.id
       ), replaced AS (
         UPDATE reply_drafts d SET status = 'replaced', decided_by = $5, decided_at = now()
         FROM conversation c, draft
         WHERE d.location_id = $1 AND d.conversation_id = c.id AND d.id <> draft.id AND d.status = 'waiting'
       )
       INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, body, author_type, author_id, status, send_key)
       SELECT $6, $1, c.id, c.contact_id, 'outbound', c.channel, c.provider, $4, 'operator', $5, 'sending', 'draft:' || draft.id
       FROM conversation c, draft
       RETURNING *`,
      [this.locationId, input.conversationId, input.draftId, input.text, input.operatorId, nanoid()],
    )
    return rows[0] ?? null
  }

  async reject(conversationId: string, draftId: string, operatorId: string): Promise<ReplyDraft | null> {
    const rows = await this.db.query<ReplyDraft>(
      `UPDATE reply_drafts SET status = 'rejected', decided_by = $4, decided_at = now()
       WHERE location_id = $1 AND conversation_id = $2 AND id = $3 AND status = 'waiting'
       RETURNING *`,
      [this.locationId, conversationId, draftId, operatorId],
    )
    return rows[0] ?? null
  }

  /** The message an earlier approval of this draft created. */
  async getApprovedMessage(conversationId: string, draftId: string): Promise<Message | null> {
    const rows = await this.db.query<Message>(
      `SELECT m.* FROM reply_drafts d JOIN messages m ON m.location_id = d.location_id AND m.id = d.message_id
       WHERE d.location_id = $1 AND d.conversation_id = $2 AND d.id = $3 AND d.status = 'approved'`,
      [this.locationId, conversationId, draftId],
    )
    return rows[0] ?? null
  }
}
