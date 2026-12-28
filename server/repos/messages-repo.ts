import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'

export interface Message {
  id: string
  location_id: string
  conversation_id: string | null
  contact_id: string | null
  direction: 'inbound' | 'outbound'
  channel: string | null
  provider: string | null
  external_id: string | null
  body: string | null
  attachments: unknown[]
  author_type: string | null
  author_id: string | null
  status: string
  /** The carrier's later word on a text: queued, sent, delivered, undelivered or failed. */
  delivery_status?: string | null
  delivery_error?: string | null
  delivery_at?: string | null
  send_key?: string | null
  /** Not confirmed: a person must check the provider and record what happened. */
  needs_check?: boolean
  created_at: string
}

export interface InboundInput {
  conversationId: string
  contactId: string | null
  channel: string
  provider: string
  externalId: string
  body: string
  attachments?: unknown[]
  authorType?: string
  /**
   * The customer texted only STOP ('out') or START ('in') from this normalized number. The opt-out change is
   * saved in the same statement as the message, so the two are saved together or not at all: a failure leaves
   * nothing saved, and the provider's retry is a fresh message that saves both. Same rules as
   * OptOutsRepo.optOut/optIn for a customer keyword (workflows/opt-outs/CONTEXT.md rule 26).
   */
  textOptChange?: { change: 'out' | 'in'; phone: string }
}

export interface OutboundInput {
  conversationId: string
  contactId: string | null
  channel: string
  body: string
  authorType: string
  authorId: string | null
  status?: string
  provider?: string
  externalId?: string | null
}

export interface StartSendInput {
  conversationId: string
  body: string
  attachments?: unknown[]
  authorType: string
  authorId: string | null
  sendKey?: string | null
}

/** Two minutes is well past the send timeout, so nothing is still trying to send it. */
const NEEDS_CHECK = `direction = 'outbound' AND (status = 'uncertain'
  OR (status = 'sending' AND created_at < now() - interval '2 minutes'))`

/**
 * Who sent an outgoing message, for its timeline row (workflows/who-made-it/CONTEXT.md).
 * An approved assistant draft is saved with the approver as its author, so the draft it came
 * from decides: the assistant made it and that person approved it. Otherwise the saved author
 * decides: a person, or the assistant with nobody approving. Any other author names nobody.
 */
const SENT_BY_JOIN = `LEFT JOIN reply_drafts r
  ON r.location_id = done.location_id AND r.message_id = done.id AND r.status = 'approved'`
const SENT_BY = `CASE WHEN r.id IS NOT NULL OR done.author_type = 'agent' THEN 'assistant'
                      WHEN done.author_type = 'operator' THEN 'person' END,
                 CASE WHEN r.id IS NULL AND done.author_type = 'operator' THEN done.author_id END,
                 r.decided_by`

export class MessagesRepo extends LocationScopedRepo {
  /**
   * Insert an inbound message. Returns the row, or null if a row with the same
   * (location, provider, external_id) already exists — the webhook dedupe guard.
   * The conflict target is location-scoped: two federated Chatwoot instances can
   * hand out the same numeric message id, and a global (provider, external_id)
   * guard would silently drop tenant B's distinct message as a "duplicate" of
   * tenant A's. Matching messages_provider_external keeps dedupe per-tenant.
   *
   * The same statement makes it the conversation's latest customer message and
   * adds the timeline event, so a crash cannot save one without the others. That
   * update also takes the row lock ReplyDraftsRepo.approve waits on.
   */
  async insertInbound(input: InboundInput): Promise<Message | null> {
    const id = nanoid()
    const opt = input.textOptChange
    // Only when this message is new (FROM saved): a retried copy changes nothing. A customer's STOP takes over
    // an opt-out a person made; START removes any opt-out. One activity row only when something changed.
    const optSql = !opt
      ? ''
      : opt.change === 'out'
        ? `, opt AS (
         INSERT INTO opt_outs (location_id, channel, address, source, operator_id)
         SELECT location_id, 'sms', $12, 'keyword', NULL FROM saved
         ON CONFLICT (location_id, channel, address) DO UPDATE
           SET source = EXCLUDED.source, operator_id = EXCLUDED.operator_id
           WHERE opt_outs.source = 'person'
         RETURNING source
       ), opt_logged AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, payload, actor_type, actor_id)
         SELECT $13, saved.location_id, saved.contact_id, 'opted_out',
                jsonb_build_object('channel', 'sms', 'address', $12::text, 'source', opt.source), 'contact', NULL
           FROM saved, opt WHERE saved.contact_id IS NOT NULL
       )`
        : `, opt AS (
         DELETE FROM opt_outs o USING saved
          WHERE o.location_id = saved.location_id AND o.channel = 'sms' AND o.address = $12
         RETURNING o.source
       ), opt_logged AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, payload, actor_type, actor_id)
         SELECT $13, saved.location_id, saved.contact_id, 'opted_in',
                jsonb_build_object('channel', 'sms', 'address', $12::text, 'source', opt.source), 'contact', NULL
           FROM saved, opt WHERE saved.contact_id IS NOT NULL
       )`
    const rows = await this.db.query<Message>(
      `WITH saved AS (
         INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, external_id, body, attachments, author_type, status)
         VALUES ($1,$2,$3,$4,'inbound',$5,$6,$7,$8,$9,$10,'received')
         ON CONFLICT (location_id, provider, external_id) DO NOTHING
         RETURNING *
       ), latest AS (
         UPDATE conversations c SET latest_inbound_id = saved.id, last_message_at = now(), status = 'open'
         FROM saved WHERE c.location_id = saved.location_id AND c.id = saved.conversation_id
       ), event AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload, actor_type)
         SELECT $11, location_id, contact_id, 'message', 'messages', id,
                jsonb_build_object('direction', 'inbound', 'body', body, 'channel', channel), 'contact'
         FROM saved
       )${optSql}
       SELECT * FROM saved`,
      [
        id,
        this.locationId,
        input.conversationId,
        input.contactId,
        input.channel,
        input.provider,
        input.externalId,
        input.body,
        JSON.stringify(input.attachments ?? []),
        input.authorType ?? 'contact',
        nanoid(),
        ...(opt ? [opt.phone, nanoid()] : []),
      ],
    )
    return rows[0] ?? null
  }

  async insertOutbound(input: OutboundInput): Promise<Message> {
    const id = nanoid()
    const rows = await this.db.query<Message>(
      `INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, external_id, body, author_type, author_id, status)
       VALUES ($1,$2,$3,$4,'outbound',$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [
        id,
        this.locationId,
        input.conversationId,
        input.contactId,
        input.channel,
        input.provider ?? null,
        input.externalId ?? null,
        input.body,
        input.authorType,
        input.authorId,
        input.status ?? 'sent',
      ],
    )
    return rows[0]!
  }

  /**
   * Save an outgoing message as `sending`, before the provider is called, and
   * replace any draft still waiting. Returns null if its send key was already used.
   * Like approval, it locks the conversation first, so the two cannot deadlock.
   */
  async startSend(input: StartSendInput): Promise<Message | null> {
    const rows = await this.db.query<Message>(
      `WITH saved AS (
         INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, body, author_type, author_id, status, send_key, attachments)
         SELECT $2, c.location_id, c.id, c.contact_id, 'outbound', c.channel, c.provider, $4, $5, $6, 'sending', $7, $8::jsonb
         FROM conversations c WHERE c.location_id = $1 AND c.id = $3
         FOR UPDATE
         ON CONFLICT (location_id, send_key) DO NOTHING
         RETURNING *
       ), replaced AS (
         UPDATE reply_drafts d SET status = 'replaced', decided_by = saved.author_id, decided_at = now()
         FROM saved
         WHERE d.location_id = saved.location_id AND d.conversation_id = saved.conversation_id AND d.status = 'waiting'
       )
       SELECT * FROM saved`,
      [
        this.locationId,
        nanoid(),
        input.conversationId,
        input.body,
        input.authorType,
        input.authorId,
        input.sendKey ?? null,
        JSON.stringify(input.attachments ?? []),
      ],
    )
    return rows[0] ?? null
  }

  async getBySendKey(sendKey: string): Promise<Message | null> {
    const rows = await this.scopedSelect<Message>('SELECT * FROM messages WHERE send_key=$2', [sendKey])
    return rows[0] ?? null
  }

  /**
   * Save the result of a send. Only a message still `sending` changes, so a late
   * result cannot overwrite a person's decision. The timeline event and the
   * conversation update are part of the same statement, for confirmed sends only.
   */
  async finishSend(
    id: string,
    status: 'sent' | 'failed' | 'uncertain',
    externalId: string | null,
  ): Promise<Message> {
    const rows = await this.db.query<Message>(
      `WITH done AS (
         UPDATE messages SET status = $3, external_id = $4
         WHERE location_id = $1 AND id = $2 AND status = 'sending'
         RETURNING *
       ), event AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload, actor_type, actor_id, approved_by)
         SELECT $5, done.location_id, done.contact_id, 'message', 'messages', done.id,
                jsonb_build_object('direction', 'outbound', 'body', done.body, 'channel', done.channel),
                ${SENT_BY}
         FROM done ${SENT_BY_JOIN} WHERE done.status = 'sent'
       ), touched AS (
         UPDATE conversations c SET last_message_at = now()
         FROM done WHERE done.status = 'sent' AND c.location_id = done.location_id AND c.id = done.conversation_id
       )
       SELECT * FROM done`,
      [this.locationId, id, status, externalId, nanoid()],
    )
    if (rows[0]) return rows[0]
    const current = await this.scopedSelect<Message>('SELECT * FROM messages WHERE id=$2', [id])
    if (!current[0]) throw new Error('message not found')
    return current[0]
  }

  /** Save a person's answer about an unconfirmed send. This never sends anything. */
  async resolve(
    conversationId: string,
    id: string,
    outcome: 'sent' | 'not_sent',
    operatorId: string,
  ): Promise<Message | null> {
    const rows = await this.db.query<Message>(
      `WITH done AS (
         UPDATE messages SET status = $4, resolved_by = $5, resolved_at = now()
         WHERE location_id = $1 AND conversation_id = $2 AND id = $3 AND ${NEEDS_CHECK}
         RETURNING *
       ), event AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload, actor_type, actor_id, approved_by)
         SELECT $6, done.location_id, done.contact_id, 'message', 'messages', done.id,
                jsonb_build_object('direction', 'outbound', 'body', done.body, 'channel', done.channel),
                ${SENT_BY}
         FROM done ${SENT_BY_JOIN} WHERE done.status = 'sent'
       ), touched AS (
         UPDATE conversations c SET last_message_at = now()
         FROM done WHERE done.status = 'sent' AND c.location_id = done.location_id AND c.id = done.conversation_id
       )
       SELECT * FROM done`,
      [this.locationId, conversationId, id, outcome === 'sent' ? 'sent' : 'failed', operatorId, nanoid()],
    )
    return rows[0] ?? null
  }

  /**
   * Keep the carrier's delivery word for a message we sent, found by the provider's own id. It only moves forward
   * (queued, sent, delivered), a failure is final, and a late or repeated callback changes nothing. It never
   * touches `status`. Returns false when no message of this location has that id.
   */
  async recordDelivery(
    provider: string,
    externalId: string,
    status: string,
    error: string | null,
  ): Promise<{ found: boolean; advanced: boolean; messageId: string | null; contactId: string | null }> {
    const rank = (col: string) =>
      `CASE ${col} WHEN 'delivered' THEN 3 WHEN 'undelivered' THEN 4 WHEN 'failed' THEN 4
            WHEN 'sent' THEN 2 WHEN 'sending' THEN 1 WHEN 'queued' THEN 1 WHEN 'accepted' THEN 1 ELSE 0 END`
    const rows = await this.db.query<{ id: string; contact_id: string | null }>(
      `UPDATE messages SET delivery_status = $4, delivery_error = $5, delivery_at = now()
        WHERE location_id = $1 AND provider = $2 AND external_id = $3 AND direction = 'outbound'
          AND ${rank("COALESCE(delivery_status, '')")} < ${rank('$4::text')}
        RETURNING id, contact_id`,
      [this.locationId, provider, externalId, status, error],
    )
    if (rows[0]) return { found: true, advanced: true, messageId: rows[0].id, contactId: rows[0].contact_id }
    const known = await this.db.query<{ id: string; contact_id: string | null }>(
      `SELECT id, contact_id FROM messages WHERE location_id = $1 AND provider = $2 AND external_id = $3 AND direction = 'outbound'`,
      [this.locationId, provider, externalId],
    )
    return { found: known.length > 0, advanced: false, messageId: known[0]?.id ?? null, contactId: known[0]?.contact_id ?? null }
  }

  listByConversation(conversationId: string): Promise<Message[]> {
    return this.scopedSelect<Message>(
      `SELECT *, (${NEEDS_CHECK}) AS needs_check FROM messages WHERE conversation_id=$2 ORDER BY created_at ASC`,
      [conversationId],
    )
  }
}
