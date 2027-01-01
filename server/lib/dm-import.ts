import { nanoid } from 'nanoid'
import type { Database } from '../db/database'

/**
 * Copy a direct-message thread that was read somewhere else (for example Beeper) into a contact's conversation
 * (workflows/dm-import/CONTEXT.md). It only saves history. It never sends, drafts, starts an automation or
 * texts anyone: the conversation uses provider 'meta', which the send path already refuses.
 */
export interface ImportedMessage {
  id: string
  direction: 'inbound' | 'outbound'
  body: string
  at: string
}

export interface ImportInput {
  contactId: string
  /** 'sms' is a Google Voice text thread read through Beeper. It is history only, like the Instagram ones. */
  channel: 'instagram' | 'sms'
  /** The source's own id for the whole thread. */
  threadId: string
  messages: ImportedMessage[]
}

export type ImportResult =
  | { ok: true; conversationId: string; saved: number; total: number; status: string }
  | { ok: false; status: 404 | 409; error: string }

const clean = (v: string) => v.replaceAll('\u0000', '')

export async function importThread(db: Database, loc: string, input: ImportInput): Promise<ImportResult> {
  const [contact] = await db.query<{ id: string }>('SELECT id FROM contacts WHERE location_id = $1 AND id = $2', [
    loc,
    input.contactId,
  ])
  if (!contact) return { ok: false, status: 404, error: 'contact not found' }

  const sorted = [...input.messages].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const last = sorted.at(-1)
  const external = `import|${input.threadId}`
  // A new thread starts open only when the customer wrote last, so old threads do not flood the queue.
  await db.query(
    `INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id, status)
     VALUES ($1,$2,$3,$4,'meta',$5,$6)
     ON CONFLICT (location_id, provider, external_id) DO NOTHING`,
    [nanoid(), loc, input.contactId, input.channel, external, last?.direction === 'inbound' ? 'open' : 'closed'],
  )
  const [conversation] = await db.query<{ id: string; contact_id: string | null; channel: string }>(
    `SELECT id, contact_id, channel FROM conversations WHERE location_id = $1 AND provider = 'meta' AND external_id = $2`,
    [loc, external],
  )
  if (!conversation) return { ok: false, status: 404, error: 'conversation not found' }
  if (conversation.channel !== input.channel) {
    return { ok: false, status: 409, error: 'this thread was saved as another kind of chat' }
  }
  if (conversation.contact_id !== input.contactId) {
    return { ok: false, status: 409, error: 'this thread already belongs to another contact' }
  }

  // Beeper's copy of a reply a person sent through the Instagram relay (workflows/ig-reply-relay) is that same reply,
  // so it takes Beeper's id instead of being saved twice. Matched on the text, which ig_beeper never sends twice in
  // one thread; one copy per reply and one reply per copy. Status and author stay as the relay and the person left them.
  const outbound = sorted.filter((m) => m.direction === 'outbound')
  if (outbound.length) {
    await db.query(
      `WITH copy AS (
         SELECT * FROM unnest($3::text[], $4::text[]) AS t(ext, body)
       ), pairs AS (
         SELECT DISTINCT ON (m.id) m.id, 'import|' || copy.ext AS external
           FROM messages m JOIN copy ON btrim(copy.body) = btrim(m.body)
          WHERE m.location_id = $1 AND m.conversation_id = $2 AND m.direction = 'outbound' AND m.provider = 'meta'
            AND m.author_type = 'operator' AND m.external_id IS NULL AND m.status IN ('sending', 'sent', 'uncertain')
            AND NOT EXISTS (SELECT 1 FROM messages x
                             WHERE x.location_id = $1 AND x.provider = 'meta' AND x.external_id = 'import|' || copy.ext)
          ORDER BY m.id, copy.ext
       ), one AS (
         SELECT DISTINCT ON (external) id, external FROM pairs ORDER BY external, id
       )
       UPDATE messages m SET external_id = one.external FROM one WHERE m.location_id = $1 AND m.id = one.id`,
      [loc, conversation.id, outbound.map((m) => m.id), outbound.map((m) => clean(m.body))],
    )
  }

  const saved = sorted.length
    ? await db.query<{ id: string }>(
        `WITH conv AS (
           SELECT id, location_id, contact_id, channel FROM conversations WHERE location_id = $1 AND id = $2 FOR UPDATE
         ), incoming AS (
           SELECT * FROM unnest($3::text[], $4::text[], $5::text[], $6::timestamptz[]) AS t(ext, dir, body, at)
         ), saved AS (
           INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, external_id,
                                 body, author_type, status, created_at)
           SELECT md5(random()::text || clock_timestamp()::text || i.ext), conv.location_id, conv.id, conv.contact_id, i.dir,
                  conv.channel, 'meta', 'import|' || i.ext, i.body,
                  CASE WHEN i.dir = 'inbound' THEN 'contact' END,
                  CASE WHEN i.dir = 'inbound' THEN 'received' ELSE 'sent' END, i.at
             FROM incoming i, conv
           ON CONFLICT (location_id, provider, external_id) DO NOTHING
           RETURNING *
         ), event AS (
           INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload, actor_type, occurred_at)
           SELECT md5(random()::text || clock_timestamp()::text || id), location_id, contact_id, 'message', 'messages', id,
                  jsonb_build_object('direction', direction, 'body', body, 'channel', channel),
                  CASE WHEN direction = 'inbound' THEN 'contact' END, created_at
             FROM saved
         )
         SELECT id FROM saved`,
        [
          loc,
          conversation.id,
          sorted.map((m) => m.id),
          sorted.map((m) => m.direction),
          sorted.map((m) => clean(m.body)),
          sorted.map((m) => new Date(m.at).toISOString()),
        ],
      )
    : []

  // Worked out from what is saved, so a repeat run puts right anything a failed run left half done. Status only
  // changes when a message newer than the thread's last one arrives, so a person's close is not undone by old history.
  const [after] = await db.query<{ status: string }>(
    `WITH newest AS (
       SELECT id, direction, created_at FROM messages
        WHERE location_id = $1 AND conversation_id = $2 AND status NOT IN ('queued', 'failed')
        ORDER BY created_at DESC, id DESC LIMIT 1
     ), inbound AS (
       SELECT id FROM messages WHERE location_id = $1 AND conversation_id = $2 AND direction = 'inbound'
        ORDER BY created_at DESC, id DESC LIMIT 1
     )
     UPDATE conversations c SET
       last_message_at = (SELECT created_at FROM newest),
       latest_inbound_id = (SELECT id FROM inbound),
       status = CASE WHEN $3::boolean AND (SELECT created_at FROM newest) > coalesce(c.last_message_at, '-infinity'::timestamptz) THEN (SELECT CASE WHEN direction = 'inbound' THEN 'open' ELSE 'closed' END FROM newest)
                     ELSE c.status END
      WHERE c.location_id = $1 AND c.id = $2 AND EXISTS (SELECT 1 FROM newest)
      RETURNING c.status`,
    [loc, conversation.id, saved.length > 0],
  )
  return {
    ok: true,
    conversationId: conversation.id,
    saved: saved.length,
    total: sorted.length,
    status: after?.status ?? 'closed',
  }
}
