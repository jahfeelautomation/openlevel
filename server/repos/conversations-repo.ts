import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'
import { inCharge } from './in-charge'

export interface Conversation {
  id: string
  location_id: string
  contact_id: string | null
  channel: string | null
  provider: string | null
  external_id: string | null
  status: string
  assignee: string | null
  last_message_at: string | null
  /** The newest customer message. A reply draft for any other message is outdated. */
  latest_inbound_id?: string | null
  created_at: string
}

export interface ConversationInput {
  provider: string
  externalId: string
  contactId: string | null
  channel: string
}

export interface InboxRow extends Conversation {
  last_message: string | null
  last_direction: 'inbound' | 'outbound' | null
  last_status: string | null
  last_files: number
  waiting: boolean
}

export interface FoundMessage {
  conversation_id: string
  contact_id: string | null
  contact_name: string | null
  channel: string | null
  message_id: string
  body: string
  direction: 'inbound' | 'outbound'
  created_at: string
}

export class ConversationsRepo extends LocationScopedRepo {
  /**
   * Words anywhere in any message, open or closed, however old. Each conversation
   * comes back once with its newest match. workflows/message-search/CONTEXT.md
   */
  searchMessages(text: string, limit = 30): Promise<FoundMessage[]> {
    const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`
    return this.db.query<FoundMessage>(
      `SELECT * FROM (
         SELECT DISTINCT ON (m.conversation_id)
                m.conversation_id, c.contact_id, ct.name AS contact_name, c.channel,
                m.id AS message_id, m.body, m.direction, m.created_at
           FROM messages m
           JOIN conversations c ON c.location_id = m.location_id AND c.id = m.conversation_id
           LEFT JOIN contacts ct ON ct.location_id = c.location_id AND ct.id = c.contact_id
          WHERE m.location_id = $1 AND m.body ILIKE $2
          ORDER BY m.conversation_id, m.created_at DESC, m.id DESC
       ) newest
       ORDER BY created_at DESC, message_id DESC
       LIMIT $3`,
      [this.locationId, pattern, limit],
    )
  }

  /**
   * Open conversations where the customer wrote last: no reply has been sent
   * since their newest message. A reply that failed, was not sent or is not
   * confirmed yet does not count. Longest waiting first. workflows/design/CONTEXT.md
   */
  listUnanswered(): Promise<
    { id: string; contact_id: string | null; contact_name: string | null; last_message: string | null; last_message_at: string; in_charge: string | null }[]
  > {
    return this.db.query(
      `SELECT c.id, c.contact_id, ct.name AS contact_name, m.body AS last_message, m.created_at AS last_message_at,
              ${inCharge('c', 'c.contact_id', 'c.assignee')}
         FROM conversations c
         JOIN messages m ON m.location_id = c.location_id AND m.id = c.latest_inbound_id
         LEFT JOIN contacts ct ON ct.location_id = c.location_id AND ct.id = c.contact_id
        WHERE c.location_id = $1 AND c.status = 'open'
          AND NOT EXISTS (
            SELECT 1 FROM messages o
             WHERE o.location_id = c.location_id AND o.conversation_id = c.id
               AND o.direction = 'outbound' AND o.status = 'sent' AND o.created_at >= m.created_at)
        ORDER BY m.created_at ASC, c.id ASC
        LIMIT 50`,
      [this.locationId],
    )
  }

  /**
   * Find a conversation by (location, provider, external_id) or create it, in one
   * atomic statement. A plain SELECT-then-INSERT races: two webhook deliveries for
   * the same Chatwoot conversation both miss the SELECT and both INSERT. The
   * ON CONFLICT against conversations_provider_external collapses that to a single
   * row - the no-op DO UPDATE (re-setting external_id to its own value) makes the
   * pre-existing row eligible for RETURNING, so the loser of the race gets the
   * winner's row back instead of a unique-violation error. The existing
   * contact_id/channel are left untouched on conflict.
   */
  async upsertByExternal(input: ConversationInput): Promise<Conversation> {
    const id = nanoid()
    const rows = await this.db.query<Conversation>(
      `INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id, status, last_message_at)
       VALUES ($1,$2,$3,$4,$5,$6,'open', now())
       ON CONFLICT (location_id, provider, external_id)
       DO UPDATE SET external_id = EXCLUDED.external_id
       RETURNING *`,
      [id, this.locationId, input.contactId, input.channel, input.provider, input.externalId],
    )
    return rows[0]!
  }

  /** The newest text thread with a contact. A Google Voice copy (provider meta) is history only, never a thread to send in. */
  async latestText(contactId: string): Promise<Conversation | undefined> {
    const rows = await this.db.query<Conversation>(
      `SELECT * FROM conversations WHERE location_id=$1 AND contact_id=$2 AND channel='sms' AND provider <> 'meta'
        ORDER BY last_message_at DESC NULLS LAST LIMIT 1`,
      [this.locationId, contactId],
    )
    return rows[0]
  }

  async touch(id: string): Promise<void> {
    await this.db.query('UPDATE conversations SET last_message_at=now() WHERE location_id=$1 AND id=$2', [
      this.locationId,
      id,
    ])
  }

  list(limit = 50): Promise<Conversation[]> {
    return this.scopedSelect<Conversation>(
      'SELECT * FROM conversations ORDER BY last_message_at DESC NULLS LAST LIMIT $2',
      [limit],
    )
  }

  /** The inbox: each conversation with its last message, and whether the customer is still waiting (see listUnanswered). */
  inbox(limit: number): Promise<InboxRow[]> {
    return this.db.query<InboxRow>(
      `SELECT c.*, last.body AS last_message, last.direction AS last_direction, last.status AS last_status,
              COALESCE(jsonb_array_length(last.attachments), 0) AS last_files,
              (c.status = 'open' AND heard.id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM messages o
                 WHERE o.location_id = c.location_id AND o.conversation_id = c.id
                   AND o.direction = 'outbound' AND o.status = 'sent' AND o.created_at >= heard.created_at)) AS waiting
         FROM conversations c
         LEFT JOIN messages heard ON heard.location_id = c.location_id AND heard.id = c.latest_inbound_id
         LEFT JOIN LATERAL (
           SELECT m.body, m.direction, m.status, m.attachments FROM messages m
            WHERE m.location_id = c.location_id AND m.conversation_id = c.id
            ORDER BY m.created_at DESC, m.id DESC LIMIT 1) last ON true
        WHERE c.location_id = $1
        ORDER BY c.last_message_at DESC NULLS LAST
        LIMIT $2`,
      [this.locationId, limit],
    )
  }

  /**
   * Assign the conversation to someone on this location's team, or clear it with null
   * (workflows/conversation-assign/CONTEXT.md). The team check and the write are one statement.
   * undefined = not in this location, or that person has no access here; nothing changes either way.
   */
  async assign(id: string, operatorId: string | null): Promise<Conversation | undefined> {
    const rows = await this.scopedWrite<Conversation>(
      `UPDATE conversations SET assignee = $2::text
        WHERE location_id = $1 AND id = $3
          AND ($2::text IS NULL OR EXISTS (
                SELECT 1 FROM operator_locations ol WHERE ol.operator_id = $2::text AND ol.location_id = $1))
        RETURNING *`,
      [operatorId, id],
    )
    return rows[0]
  }

  /**
   * Close or reopen. Only a real change is saved, with one activity row on the contact by that person, in the
   * same statement, so a double-click or a repeat changes nothing more. undefined = not in this location.
   */
  async setStatus(id: string, status: 'open' | 'closed', operatorId: string): Promise<Conversation | undefined> {
    const rows = await this.scopedWrite<Conversation>(
      `WITH changed AS (
         UPDATE conversations SET status = $2
          WHERE location_id = $1 AND id = $3 AND status IS DISTINCT FROM $2
          RETURNING *
       ), logged AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload, actor_type, actor_id)
         SELECT $4, $1, contact_id, $5, 'conversations', id, '{}'::jsonb, 'person', $6
           FROM changed WHERE contact_id IS NOT NULL
       )
       SELECT * FROM changed`,
      [status, id, nanoid(), status === 'closed' ? 'conversation_closed' : 'conversation_reopened', operatorId],
    )
    return rows[0] ?? (await this.get(id))
  }

  async get(id: string): Promise<Conversation | undefined> {
    const rows = await this.scopedSelect<Conversation>('SELECT * FROM conversations WHERE id=$2', [id])
    return rows[0]
  }
}
