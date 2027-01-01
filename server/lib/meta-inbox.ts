import { nanoid } from 'nanoid'
import type { Database } from '../db/database'
import { type Notify, tellEvent } from '../notifications/people-alerts'
import { isRefusedData } from './db-errors'
import { inboundMessageEvent } from './event-key'
import { type MetaConnection, SWITCH_ON, checkConnection, pageToken, setProblem } from './meta-connection'
import { type MetaChannel, MetaGraph, isSignedOut } from './meta-graph'

/**
 * Instagram and Messenger messages into the inbox (workflows/social-inbox/CONTEXT.md). Receive only: nothing here
 * sends, drafts a reply or starts an automation.
 */
const LOOKUP_BUDGET_MS = 3000
const SWEEP_LOOKUPS = 25
const DELETED = '[Message deleted by the sender]'
const LABELS: Record<string, string> = {
  image: '[Photo]',
  video: '[Video]',
  audio: '[Voice message]',
  file: '[File]',
  story_mention: '[Mentioned you in a story]',
  share: '[Shared post]',
  post: '[Shared post]',
  ig_post: '[Shared post]',
  reel: '[Shared reel]',
  ig_reel: '[Shared reel]',
}

interface Incoming {
  channel: MetaChannel
  accountId: string
  personId: string
  mid: string
  fromUs: boolean
  deleted: boolean
  body: string
  sentAt: Date
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {})
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : [])
const metaId = (v: unknown) => (/^\d{1,40}$/.test(String(v ?? '')) ? String(v) : null)
/** Postgres cannot store a NUL character. */
const clean = (v: unknown) => (typeof v === 'string' ? v.replaceAll('\u0000', '') : '')

/** Meta sends milliseconds. A missing or future time becomes now, so it cannot pin a chat to the top. */
function sentAt(raw: unknown): Date {
  const ms = Number(raw)
  return ms > 0 && ms < Date.now() ? new Date(ms) : new Date()
}

function readBody(message: Json): string {
  if (message.is_deleted === true) return DELETED
  const labels = arr(message.attachments).map((a) => LABELS[String(a.type)] ?? '[Attachment]')
  return [clean(message.text).trim(), ...labels].filter(Boolean).join('\n') || '[Message that cannot be shown here]'
}

/** Every message in a delivery. Reads, reactions and anything malformed are left out. */
function readDelivery(payload: unknown): Incoming[] {
  const { object, entry } = obj(payload)
  const channel = object === 'instagram' ? 'instagram' : object === 'page' ? 'messenger' : null
  if (!channel) return []
  return arr(entry).flatMap((e) => {
    const accountId = metaId(e.id)
    if (!accountId) return []
    // `standby` holds the same events when another app on this Page answers first.
    return [...arr(e.messaging), ...arr(e.standby)].flatMap((event): Incoming[] => {
      const message = obj(event.message)
      const mid = clean(message.mid)
      const sender = metaId(obj(event.sender).id)
      const fromUs = message.is_echo === true || sender === accountId
      const personId = fromUs ? metaId(obj(event.recipient).id) : sender
      if (!mid || !personId || personId === accountId) return []
      const deleted = message.is_deleted === true
      return [{ channel, accountId, personId, mid, fromUs, deleted, body: readBody(message), sentAt: sentAt(event.timestamp) }]
    })
  })
}

/**
 * Save a verified delivery. Tries every message, then throws if any might save on another try, so Meta sends it again.
 * One that never will is logged and left out: Meta switches off a webhook that keeps failing, for every location.
 */
export async function receiveDelivery(db: Database, graph: MetaGraph, payload: unknown, notify?: Notify): Promise<void> {
  const accounts = new Map<string, MetaConnection | null>()
  const unlinked = new Map<string, MetaConnection>()
  const saved = new Set<string>()
  const arrived: { locationId: string; messageId: string }[] = []
  let failure: unknown
  for (const m of readDelivery(payload)) {
    try {
      let connection = accounts.get(m.accountId)
      if (connection === undefined) {
        connection = await findAccount(db, m.channel, m.accountId)
        accounts.set(m.accountId, connection)
      }
      if (!connection) continue
      const conversation = await saveMessage(db, connection.location_id, m)
      saved.add(connection.location_id)
      if (conversation && !conversation.contact_id) unlinked.set(conversation.id, connection)
      if (conversation?.messageId && !m.fromUs && !m.deleted) {
        arrived.push({ locationId: connection.location_id, messageId: conversation.messageId })
      }
    } catch (err) {
      if (isRefusedData(err)) console.error('meta: a message was refused and left out', err)
      else failure = err
    }
  }
  if (saved.size) {
    await db.query('UPDATE meta_connections SET last_event_at = now() WHERE location_id = ANY($1::text[])', [[...saved]])
  }
  // The messages are safe. Finding out who wrote them must fit in the time Meta gives us to answer; the sweep finishes.
  const signal = AbortSignal.timeout(LOOKUP_BUDGET_MS)
  await Promise.all(
    [...unlinked].slice(0, SWEEP_LOOKUPS).map(([id, connection]) =>
      identify(db, graph, connection, id, signal).catch((err) => console.error('meta: could not link a sender', err)),
    ),
  )
  // After the names are known, so the alert can say who wrote. Before the error, because Meta sends the whole delivery
  // again after one and the messages saved here are no longer new then.
  for (const m of arrived) await tellEvent({ db, notify }, inboundMessageEvent({ ...m, contactId: null }))
  if (failure) throw failure
}

/** The connection for an account, only while its location has the inbox switched on. */
async function findAccount(db: Database, channel: MetaChannel, accountId: string): Promise<MetaConnection | null> {
  const [row] = await db.query<MetaConnection>(
    `SELECT c.* FROM meta_connections c JOIN locations l ON l.id = c.location_id
      WHERE c.${channel === 'instagram' ? 'ig_id' : 'page_id'} = $1 AND ${SWITCH_ON}`,
    [accountId],
  )
  return row ?? null
}

interface ConversationLink {
  id: string
  contact_id: string | null
}

/** `messageId` is set only when this delivery is the one that saved it. */
async function saveMessage(
  db: Database, loc: string, m: Incoming,
): Promise<(ConversationLink & { messageId: string | null }) | null> {
  const external = `${m.accountId}|${m.personId}`
  // A message of ours only joins a chat the person started. People we merely wrote to are not filed.
  if (!m.fromUs) {
    await db.query(
      `INSERT INTO conversations (id, location_id, channel, provider, external_id, status) VALUES ($1,$2,$3,'meta',$4,'open')
       ON CONFLICT (location_id, provider, external_id) DO NOTHING`,
      [nanoid(), loc, m.channel, external],
    )
  }
  const [conversation] = await db.query<ConversationLink>(
    `SELECT id, contact_id FROM conversations WHERE location_id = $1 AND provider = 'meta' AND external_id = $2`,
    [loc, external],
  )
  if (!conversation) return null
  // Written in the Instagram or Messenger app, or by another tool on the Page: Meta does not say which, so no author.
  const author = m.fromUs ? null : 'contact'
  await db.query(
    `INSERT INTO meta_people (conversation_id, location_id, channel, account_id, person_id) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT DO NOTHING`,
    [conversation.id, loc, m.channel, m.accountId, m.personId],
  )
  // Locking the conversation first means a contact linked at the same moment is either seen here or backfilled after.
  const saved = await db.query<{ id: string }>(
    `WITH conv AS (
       SELECT id, location_id, contact_id FROM conversations WHERE location_id = $1 AND id = $2 FOR UPDATE
     ), saved AS (
       INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, external_id,
                             body, author_type, status, created_at)
       SELECT $3, location_id, id, contact_id, $4, $5, 'meta', $6, $7, $8, $9, $10::timestamptz FROM conv
       ON CONFLICT (location_id, provider, external_id) DO NOTHING
       RETURNING *
     ), latest AS (
       UPDATE conversations c SET
         last_message_at = greatest(c.last_message_at, saved.created_at),
         status = CASE WHEN saved.direction = 'inbound' THEN 'open' ELSE c.status END,
         latest_inbound_id = CASE WHEN saved.direction = 'inbound' AND NOT EXISTS (
             SELECT 1 FROM messages n
              WHERE n.location_id = c.location_id AND n.id = c.latest_inbound_id AND n.created_at > saved.created_at)
           THEN saved.id ELSE c.latest_inbound_id END
       FROM saved WHERE c.location_id = saved.location_id AND c.id = saved.conversation_id
     ), event AS (
       INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload, actor_type, occurred_at)
       SELECT $11, location_id, contact_id, 'message', 'messages', id,
              jsonb_build_object('direction', direction, 'body', body, 'channel', channel),
              CASE WHEN direction = 'inbound' THEN 'contact' END, created_at
         FROM saved
     )
     SELECT id FROM saved`,
    [
      loc, conversation.id, nanoid(), m.fromUs ? 'outbound' : 'inbound', m.channel, m.mid, m.body,
      author, m.fromUs ? 'sent' : 'received', m.sentAt.toISOString(), nanoid(),
    ],
  )
  if (m.deleted && !saved.length) await blankMessage(db, loc, m.mid)
  return { ...conversation, messageId: saved[0]?.id ?? null }
}

/** The sender took the message back, so the words go from the thread and from the contact's timeline. */
async function blankMessage(db: Database, loc: string, mid: string): Promise<void> {
  await db.query(
    `WITH gone AS (
       UPDATE messages SET body = $3 WHERE location_id = $1 AND provider = 'meta' AND external_id = $2 RETURNING id
     )
     UPDATE timeline_events t SET payload = jsonb_set(t.payload, '{body}', to_jsonb($3::text))
       FROM gone WHERE t.location_id = $1 AND t.ref_table = 'messages' AND t.ref_id = gone.id`,
    [loc, mid, DELETED],
  )
}

/** Put the conversation's contact on messages saved before it was known. With no id, on every Meta conversation. */
async function backfill(db: Database, conversationId: string | null = null): Promise<void> {
  await db.query(
    `WITH fixed AS (
       UPDATE messages m SET contact_id = c.contact_id FROM conversations c
        WHERE c.location_id = m.location_id AND c.id = m.conversation_id AND c.provider = 'meta'
          AND c.contact_id IS NOT NULL AND m.contact_id IS NULL AND ($1::text IS NULL OR c.id = $1::text)
       RETURNING m.id, m.location_id, m.contact_id
     )
     UPDATE timeline_events t SET contact_id = fixed.contact_id
       FROM fixed
      WHERE t.location_id = fixed.location_id AND t.ref_table = 'messages' AND t.ref_id = fixed.id AND t.contact_id IS NULL`,
    [conversationId],
  )
}

/**
 * Ask Meta who wrote, then link one contact. Without a name or handle nothing is linked, because a guess would make
 * a duplicate. It is tried again on their next message or by the sweep, once the wait is over, and each wait is longer.
 */
async function identify(
  db: Database,
  graph: MetaGraph,
  connection: MetaConnection,
  conversationId: string,
  signal?: AbortSignal,
): Promise<void> {
  const [person] = await db.query<{ channel: MetaChannel; person_id: string }>(
    `UPDATE meta_people SET lookups = lookups + 1,
            next_lookup_at = now() + make_interval(mins => least(lookups * lookups, 1440))
      WHERE conversation_id = $1 AND next_lookup_at <= now() RETURNING channel, person_id`,
    [conversationId],
  )
  if (!person) return
  const token = await pageToken(db, connection)
  if (token === null) return
  let found: Who
  try {
    const who = await graph.person(person.channel, person.person_id, token, signal)
    found = { handle: clean(who.handle) || null, name: clean(who.name) || null }
  } catch (err) {
    if (isSignedOut(err)) await setProblem(db, connection, 'signin')
    return
  }
  // An Instagram person is only matched by handle, so a name alone is not enough to file them.
  if (!(person.channel === 'instagram' ? found.handle : found.name)) return
  await db.query('UPDATE meta_people SET handle = $2, name = $3 WHERE conversation_id = $1', [
    conversationId,
    found.handle,
    found.name,
  ])
  await linkContact(db, connection.location_id, conversationId, person.channel, found)
  await backfill(db, conversationId)
}

interface Who {
  handle: string | null
  name: string | null
}

/** Both writes only happen while the conversation has no contact, so two at once still make one contact. */
async function linkContact(db: Database, loc: string, conversationId: string, channel: MetaChannel, who: Who): Promise<void> {
  const match = who.handle ? await contactByHandle(db, loc, who.handle) : null
  if (match) {
    await db.query('UPDATE conversations SET contact_id = $3 WHERE location_id = $1 AND id = $2 AND contact_id IS NULL', [
      loc,
      conversationId,
      match,
    ])
    return
  }
  await db.query(
    `WITH target AS (
       SELECT id, location_id FROM conversations WHERE location_id = $1 AND id = $2 AND contact_id IS NULL FOR UPDATE
     ), made AS (
       INSERT INTO contacts (id, location_id, name, source, tags)
       SELECT $3, location_id, $4, $5::text, ARRAY['source-' || $5::text] FROM target
       RETURNING id, location_id
     ), noted AS (
       INSERT INTO contact_notes (id, location_id, contact_id, body)
       SELECT $6, location_id, id, $7::text FROM made WHERE $7::text IS NOT NULL
     )
     UPDATE conversations c SET contact_id = made.id FROM made WHERE c.location_id = made.location_id AND c.id = $2`,
    [
      loc, conversationId, nanoid(), who.name ?? who.handle, channel, nanoid(),
      who.handle ? `@${who.handle} on Instagram` : null,
    ],
  )
}

/**
 * The contact a handle already belongs to: a note line that starts "@handle on Instagram" or "@handle commented on
 * Instagram", or a contact that came from Instagram with the handle as its name. Live before archived, then oldest.
 */
async function contactByHandle(db: Database, loc: string, handle: string): Promise<string | null> {
  if (!/^[A-Za-z0-9._]{1,64}$/.test(handle)) return null
  // Notes written as markdown escape the underscore, so a backslash is allowed before . and _
  const escaped = handle.replace(/[._]/g, (ch) => `\\\\?[${ch}]`)
  const [row] = await db.query<{ id: string }>(
    `SELECT ct.id FROM contacts ct
      WHERE ct.location_id = $1
        AND (EXISTS (SELECT 1 FROM contact_notes n
                      WHERE n.location_id = ct.location_id AND n.contact_id = ct.id AND n.body ~ $2)
             OR ('source-instagram' = ANY(ct.tags) AND lower(ltrim(ct.name, '@')) = lower($3)))
      ORDER BY (ct.archived_at IS NOT NULL), ct.created_at, ct.id LIMIT 1`,
    [loc, `(?in)^\\s*@${escaped}\\s+(commented\\s+)?on\\s+Instagram\\M`, handle],
  )
  return row?.id ?? null
}

/** The background round: check each switched-on connection hourly, and finish linking people Meta could not name. */
export async function sweepMeta(deps: { db: Database; fetchImpl?: typeof fetch }): Promise<void> {
  const { db } = deps
  const graph = new MetaGraph(deps.fetchImpl)
  const connections = `FROM meta_connections c JOIN locations l ON l.id = c.location_id AND ${SWITCH_ON}`
  const due = await db.query<MetaConnection>(
    `SELECT c.* ${connections} WHERE c.checked_at IS NULL OR c.checked_at < now() - interval '1 hour'`,
  )
  for (const connection of due) await checkConnection(db, graph, connection)
  const people = await db.query<MetaConnection & { conversation_id: string }>(
    `SELECT c.*, p.conversation_id ${connections}
       JOIN meta_people p ON p.location_id = c.location_id AND p.account_id IN (c.page_id, c.ig_id)
       JOIN conversations v ON v.id = p.conversation_id AND v.contact_id IS NULL
      WHERE c.problem IS NULL AND p.next_lookup_at <= now()
      ORDER BY p.next_lookup_at LIMIT ${SWEEP_LOOKUPS}`,
  )
  for (const row of people) await identify(db, graph, row, row.conversation_id)
  await backfill(db)
}

/** Keep sweeping until the returned function is called. Each round starts after the last one ends. */
export function startMetaSweeper(deps: { db: Database }, intervalMs = 5 * 60_000): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const round = async () => {
    await sweepMeta(deps).catch((err) => console.error('meta sweep failed', err))
    if (!stopped) timer = setTimeout(() => void round(), intervalMs)
  }
  void round()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

/** Adds what the inbox shows for a Meta conversation: who it is, and when Meta stops allowing a reply. */
export async function withSocialDetails<T extends { id: string; provider?: string | null }>(
  db: Database,
  loc: string,
  conversations: T[],
): Promise<T[]> {
  const ids = conversations.filter((c) => c.provider === 'meta').map((c) => c.id)
  if (!ids.length) return conversations
  const rows = await db.query<{ id: string }>(
    `SELECT c.id, ct.name AS contact_name, p.handle,
            (c.channel = 'instagram' AND c.external_id LIKE 'import|%') AS relay_reply,
            (SELECT max(m.created_at) FROM messages m
              WHERE m.location_id = c.location_id AND m.conversation_id = c.id AND m.direction = 'inbound' AND c.channel <> 'sms')
              + interval '24 hours' AS reply_window_ends_at
       FROM conversations c
       LEFT JOIN contacts ct ON ct.location_id = c.location_id AND ct.id = c.contact_id
       LEFT JOIN meta_people p ON p.conversation_id = c.id
      WHERE c.location_id = $1 AND c.id = ANY($2::text[])`,
    [loc, ids],
  )
  const details = new Map(rows.map((r) => [r.id, r]))
  return conversations.map((c) => ({ ...c, ...details.get(c.id) }))
}
