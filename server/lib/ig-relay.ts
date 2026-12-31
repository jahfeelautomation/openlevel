import { nanoid } from 'nanoid'
import type { Database } from '../db/database'
import type { Conversation } from '../repos/conversations-repo'
import type { Message } from '../repos/messages-repo'

/**
 * Instagram replies from the composer, sent by a relay on the computer that reads the thread
 * (workflows/ig-reply-relay/CONTEXT.md). OpenLevel never talks to Instagram here: a person's Send saves the
 * reply as `queued`, the relay claims it (`sending`), sends it once through Beeper and writes back
 * `sent`, `failed` or `uncertain` with a plain reason. Nothing else can queue one: not the assistant, an
 * approved draft, an automation or the agents login.
 */

/** A thread copied in from Beeper (dm-import), so the relay has a chat to send into. */
export const isRelayThread = (c: Pick<Conversation, 'provider' | 'channel' | 'external_id'>): boolean =>
  c.provider === 'meta' && c.channel === 'instagram' && (c.external_id ?? '').startsWith('import|')

/** Instagram's own cap on one direct message. */
export const IG_LIMIT = 1000
export const NO_EM_DASH = 'Instagram replies cannot contain an em dash. Use a comma or a period instead.'
export const PERSON_ONLY = 'Only a person can send an Instagram reply.'
const RELAY_WHERE = `m.provider = 'meta' AND m.direction = 'outbound' AND c.channel = 'instagram'
  AND c.external_id LIKE 'import|%'`

export type QueueResult =
  | { ok: true; status: 202; message: Message }
  | { ok: false; status: 400 | 409; error: string }

/** Save a person's reply as `queued`. A repeated send key returns the first one instead of a second. */
export async function queueRelayReply(
  db: Database,
  loc: string,
  input: { conversationId: string; body: string; operatorId: string; sendKey: string | null },
): Promise<QueueResult> {
  const body = input.body.trim()
  if (!body) return { ok: false, status: 400, error: 'Write a message first.' }
  if (/[\u2014\u2015]/.test(body)) return { ok: false, status: 400, error: NO_EM_DASH }
  if (body.length > IG_LIMIT) {
    return { ok: false, status: 400, error: `Instagram messages can be at most ${IG_LIMIT} characters.` }
  }
  const [saved] = await db.query<Message>(
    `INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, body,
                           author_type, author_id, status, send_key)
     SELECT $2, c.location_id, c.id, c.contact_id, 'outbound', c.channel, c.provider, $4, 'operator', $5, 'queued', $6
       FROM conversations c
      WHERE c.location_id = $1 AND c.id = $3 AND c.provider = 'meta' AND c.channel = 'instagram'
        AND c.external_id LIKE 'import|%'
     ON CONFLICT (location_id, send_key) DO NOTHING
     RETURNING *`,
    [loc, nanoid(), input.conversationId, body, input.operatorId, input.sendKey],
  )
  if (saved) return { ok: true, status: 202, message: saved }
  const [first] = input.sendKey
    ? await db.query<Message>('SELECT * FROM messages WHERE location_id = $1 AND send_key = $2', [loc, input.sendKey])
    : []
  if (first && first.conversation_id === input.conversationId && first.body === body) {
    return { ok: true, status: 202, message: first }
  }
  return { ok: false, status: 409, error: 'This send key was already used for a different message.' }
}

export interface QueuedReply {
  id: string
  conversation_id: string
  contact_id: string | null
  /** Beeper's chat id: the conversation's external id without `import|`. */
  thread_id: string
  /** Who the thread must be with, from the contact. Null when the contact has no handle. */
  handle: string | null
  body: string
  created_at: string
}

/** Every reply waiting for the relay in this location, oldest first. Reading it changes nothing. */
export function listQueued(db: Database, loc: string): Promise<QueuedReply[]> {
  return db.query<QueuedReply>(
    `SELECT m.id, m.conversation_id, m.contact_id, substr(c.external_id, 8) AS thread_id, m.body, m.created_at,
            COALESCE(NULLIF(ltrim(ct.custom_fields->>'instagram_handle', '@'), ''),
                     CASE WHEN 'source-instagram' = ANY(ct.tags) THEN NULLIF(ltrim(ct.name, '@'), '') END) AS handle
       FROM messages m
       JOIN conversations c ON c.location_id = m.location_id AND c.id = m.conversation_id
       LEFT JOIN contacts ct ON ct.location_id = m.location_id AND ct.id = m.contact_id
      WHERE m.location_id = $1 AND m.status = 'queued' AND ${RELAY_WHERE}
      ORDER BY m.created_at, m.id`,
    [loc],
  )
}

/**
 * The relay takes one reply before it sends it: `queued` becomes `sending` once, so two relays can never both
 * send it. Its time becomes the send time, so the two-minute "needs checking" clock starts now.
 */
export async function claimQueued(db: Database, loc: string, id: string): Promise<Message | null> {
  const [claimed] = await db.query<Message>(
    `UPDATE messages m SET status = 'sending', created_at = now()
       FROM conversations c
      WHERE m.location_id = $1 AND m.id = $2 AND m.status = 'queued'
        AND c.location_id = m.location_id AND c.id = m.conversation_id AND ${RELAY_WHERE}
      RETURNING m.*`,
    [loc, id],
  )
  return claimed ?? null
}

export type RelayOutcome = 'sent' | 'failed' | 'uncertain'

/**
 * Save what the relay saw. Only a reply still `sending` changes, so a person's answer is never overwritten. A sent
 * reply takes Beeper's message id as `import|<id>`, so the next import does not show it twice, and gets its
 * timeline row like any other sent message.
 */
export async function recordRelayResult(
  db: Database,
  loc: string,
  id: string,
  input: { outcome: RelayOutcome; reason: string | null; beeperMessageId: string | null },
): Promise<Message | null> {
  const save = (externalId: string | null) =>
    db.query<Message>(
      `WITH done AS (
         UPDATE messages SET status = $3, external_id = $4, delivery_error = $5
          WHERE location_id = $1 AND id = $2 AND status = 'sending' AND provider = 'meta' AND direction = 'outbound'
          RETURNING *
       ), event AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload, actor_type, actor_id)
         SELECT $6, location_id, contact_id, 'message', 'messages', id,
                jsonb_build_object('direction', 'outbound', 'body', body, 'channel', channel), 'person', author_id
           FROM done WHERE status = 'sent'
       ), touched AS (
         UPDATE conversations c SET last_message_at = now()
           FROM done WHERE done.status = 'sent' AND c.location_id = done.location_id AND c.id = done.conversation_id
       )
       SELECT * FROM done`,
      [loc, id, input.outcome, externalId, input.reason, nanoid()],
    )
  const external = input.beeperMessageId ? `import|${input.beeperMessageId}` : null
  try {
    return (await save(external))[0] ?? null
  } catch (e) {
    if (!external || !String((e as { message?: string })?.message ?? e).includes('messages_provider_external')) throw e
    // The import saved Beeper's copy of this reply first. Take its place, so the thread shows the reply once, with
    // who sent it. Only the import's own copy in the same thread goes, and only while this reply is still sending.
    await db.query(
      `WITH gone AS (
         DELETE FROM messages x
          USING messages m
          WHERE m.location_id = $1 AND m.id = $2 AND m.status = 'sending'
            AND x.location_id = m.location_id AND x.conversation_id = m.conversation_id AND x.provider = 'meta'
            AND x.external_id = $3 AND x.direction = 'outbound' AND x.author_type IS NULL AND x.id <> m.id
          RETURNING x.id
       )
       DELETE FROM timeline_events t USING gone
        WHERE t.location_id = $1 AND t.ref_table = 'messages' AND t.ref_id = gone.id`,
      [loc, id, external],
    )
    try {
      return (await save(external))[0] ?? null
    } catch (again) {
      if (!String((again as { message?: string })?.message ?? again).includes('messages_provider_external')) throw again
      return (await save(null))[0] ?? null
    }
  }
}

/** A person takes back a reply the relay has not taken yet. It never sends. */
export async function cancelQueued(db: Database, loc: string, conversationId: string, id: string, operatorId: string) {
  const [done] = await db.query<Message>(
    `UPDATE messages SET status = 'failed', delivery_error = 'Cancelled before it was sent.',
            resolved_by = $4, resolved_at = now()
      WHERE location_id = $1 AND conversation_id = $2 AND id = $3 AND status = 'queued' AND direction = 'outbound'
      RETURNING *`,
    [loc, conversationId, id, operatorId],
  )
  return done ?? null
}
