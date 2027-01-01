import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { createSession } from '../lib/session'

// DM import (workflows/dm-import/CONTEXT.md). Every name and id here is made up.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_dm'
let pg: PGlite
let db: Database
let app: ReturnType<typeof createApp>
let dispatched: unknown[]
let inbound: unknown[]
type Row = Record<string, any>

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(SCHEMA)
  db = new PgliteDatabase(pg)
}, 120_000)
afterAll(() => pg.close())

beforeEach(async () => {
  dispatched = []
  inbound = []
  await db.query('DELETE FROM locations')
  await db.query('DELETE FROM operators')
  await db.query("INSERT INTO locations (id,name,slug) VALUES ($1,'DM Co','dmco'),('loc_o','Other','other')", [LOC])
  await db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ('own','o@x.test','Owner','owner','x')")
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('own',$1)", [LOC])
  await db.query("INSERT INTO contacts (id, location_id, name) VALUES ('c1',$1,'pat'),('c2','loc_o','other')", [LOC])
  app = createApp({
    db,
    sessionSecret: 's',
    webhookSecret: 'w',
    onInbound: async (e) => void inbound.push(e),
    dispatch: async (e) => void dispatched.push(e),
  })
})

const auth = { authorization: `Bearer ${createSession({ operatorId: 'own' }, 's')}`, 'content-type': 'application/json' }
const post = (body: unknown, loc = LOC) =>
  app.request(`https://x.test/api/loc/${loc}/conversations/import`, { method: 'POST', headers: auth, body: JSON.stringify(body) })
const msg = (id: string, direction: 'inbound' | 'outbound', body: string, at: string) => ({ id, direction, body, at })
const thread = (messages: Row[], contactId = 'c1') => ({ contactId, channel: 'instagram', threadId: 'chat-1', messages })
const T = ['2026-12-20T10:00:00Z', '2026-12-20T10:05:00Z', '2026-12-20T10:10:00Z']

describe('importing a thread', () => {
  test('saves both directions with their times on the conversation and the contact timeline, and starts nothing', async () => {
    const r = await post(thread([msg('b', 'inbound', 'kit please', T[1]!), msg('a', 'outbound', 'hi', T[0]!)]))
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ saved: 2, total: 2, status: 'open' })
    const msgs = await db.query<Row>('SELECT direction, body, created_at, contact_id, provider FROM messages ORDER BY created_at')
    expect(msgs.map((m) => [m.direction, m.body, m.contact_id, m.provider])).toEqual([
      ['outbound', 'hi', 'c1', 'meta'],
      ['inbound', 'kit please', 'c1', 'meta'],
    ])
    expect(new Date(msgs[0]!.created_at).toISOString()).toBe('2026-12-20T10:00:00.000Z')
    const tl = await db.query<Row>("SELECT payload FROM timeline_events WHERE contact_id='c1' AND type='message' ORDER BY occurred_at")
    expect(tl.map((t) => t.payload.body)).toEqual(['hi', 'kit please'])
    const [conv] = await db.query<Row>('SELECT * FROM conversations')
    expect(conv).toMatchObject({ contact_id: 'c1', channel: 'instagram', status: 'open' })
    expect(conv!.latest_inbound_id).toBe((await db.query<Row>("SELECT id FROM messages WHERE direction='inbound'"))[0]!.id)
    expect(dispatched).toEqual([])
    expect(inbound).toEqual([])
    expect(await db.query('SELECT 1 FROM reply_drafts')).toEqual([])
  })

  test('a repeat run saves nothing new; new messages are added once', async () => {
    const first = [msg('a', 'outbound', 'hi', T[0]!), msg('b', 'inbound', 'yes', T[1]!)]
    await post(thread(first))
    expect(await (await post(thread(first))).json()).toMatchObject({ saved: 0, total: 2 })
    expect(await (await post(thread([...first, msg('c', 'outbound', 'sent it', T[2]!)]))).json()).toMatchObject({ saved: 1, status: 'closed' })
    expect((await db.query('SELECT 1 FROM messages')).length).toBe(3)
    expect((await db.query("SELECT 1 FROM timeline_events WHERE type='message'")).length).toBe(3)
    expect((await db.query('SELECT 1 FROM conversations')).length).toBe(1)
  })

  test('a thread where we wrote last starts closed; a new customer message reopens it', async () => {
    await post(thread([msg('a', 'inbound', 'hey', T[0]!), msg('b', 'outbound', 'hi', T[1]!)]))
    expect((await db.query<Row>('SELECT status FROM conversations'))[0]!.status).toBe('closed')
    await post(thread([msg('a', 'inbound', 'hey', T[0]!), msg('b', 'outbound', 'hi', T[1]!), msg('c', 'inbound', 'more', T[2]!)]))
    expect((await db.query<Row>('SELECT status FROM conversations'))[0]!.status).toBe('open')
  })

  test('a person closing it stays closed on a repeat run', async () => {
    const m = [msg('a', 'inbound', 'hey', T[0]!)]
    await post(thread(m))
    await db.query("UPDATE conversations SET status='closed'")
    await post(thread(m))
    expect((await db.query<Row>('SELECT status FROM conversations'))[0]!.status).toBe('closed')
  })

  test('refuses a contact from another location and bad input; a reply waits for the relay and sends nothing', async () => {
    expect((await post(thread([msg('a', 'inbound', 'x', T[0]!)], 'c2'))).status).toBe(404)
    expect((await post({ ...thread([]), channel: 'email' })).status).toBe(400)
    expect((await post(thread([msg('a', 'inbound', 'x', 'not a time')]))).status).toBe(400)
    await post(thread([msg('a', 'inbound', 'x', T[0]!)]))
    const [conv] = await db.query<Row>('SELECT id FROM conversations')
    const r = await app.request(`https://x.test/api/loc/${LOC}/conversations/${conv!.id}/messages`, {
      method: 'POST', headers: auth, body: JSON.stringify({ body: 'hello' }),
    })
    expect(r.status).toBe(202)
    expect(await db.query("SELECT status FROM messages WHERE direction='outbound'")).toEqual([{ status: 'queued' }])
    expect(dispatched).toEqual([])
  })

  test('a closed thread stays closed when only older history is added; a thread keeps its contact', async () => {
    await post(thread([msg('b', 'inbound', 'hey', T[1]!)]))
    await db.query("UPDATE conversations SET status='closed'")
    await post(thread([msg('a', 'inbound', 'older', T[0]!), msg('b', 'inbound', 'hey', T[1]!)]))
    expect((await db.query<Row>('SELECT status FROM conversations'))[0]!.status).toBe('closed')
    await db.query("INSERT INTO contacts (id, location_id, name) VALUES ('c3',$1,'sam')", [LOC])
    expect((await post(thread([msg('z', 'inbound', 'x', T[2]!)], 'c3'))).status).toBe(409)
  })

  test('needs a signed-in operator', async () => {
    const r = await app.request(`https://x.test/api/loc/${LOC}/conversations/import`, { method: 'POST', body: '{}' })
    expect(r.status).toBe(401)
  })
})

describe('Google Voice text threads (channel sms)', () => {
  const sms = (messages: Row[]) => ({ ...thread(messages), channel: 'sms', threadId: 'gv-chat-1' })

  test('saves an sms copy as history only: no send, draft, automation or alert', async () => {
    const r = await post(sms([msg('a', 'inbound', 'do you do inspections?', T[0]!), msg('b', 'outbound', 'yes', T[1]!)]))
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ saved: 2, total: 2, status: 'closed' })
    const [conv] = await db.query<Row>('SELECT * FROM conversations')
    expect(conv).toMatchObject({ channel: 'sms', provider: 'meta', external_id: 'import|gv-chat-1', contact_id: 'c1' })
    const msgs = await db.query<Row>('SELECT channel, provider, status FROM messages ORDER BY created_at')
    expect(msgs).toEqual([
      { channel: 'sms', provider: 'meta', status: 'received' },
      { channel: 'sms', provider: 'meta', status: 'sent' },
    ])
    expect(dispatched).toEqual([])
    expect(inbound).toEqual([])
    expect(await db.query('SELECT 1 FROM reply_drafts')).toEqual([])
    expect(await db.query('SELECT 1 FROM opt_outs')).toEqual([])
    // a repeat run saves nothing new
    expect(await (await post(sms([msg('a', 'inbound', 'do you do inspections?', T[0]!)]))).json()).toMatchObject({ saved: 0 })
  })

  test('a reply to an sms copy is refused: nothing is queued, sent or texted', async () => {
    await post(sms([msg('a', 'inbound', 'hi', T[0]!)]))
    const [conv] = await db.query<Row>('SELECT id FROM conversations')
    const r = await app.request(`https://x.test/api/loc/${LOC}/conversations/${conv!.id}/messages`, {
      method: 'POST', headers: auth, body: JSON.stringify({ body: 'hello' }),
    })
    expect(r.status).toBe(409)
    expect((await r.json()) as Row).toMatchObject({ error: expect.stringContaining('Beeper') })
    expect(await db.query("SELECT 1 FROM messages WHERE direction='outbound'")).toEqual([])
    expect(dispatched).toEqual([])
  })

  test('the inbox marks the sms copy so the screen shows a read-only note and no send box', async () => {
    await post(sms([msg('a', 'inbound', 'hi', T[0]!)]))
    const list = await app.request(`https://x.test/api/loc/${LOC}/conversations`, { headers: auth })
    const { conversations } = (await list.json()) as { conversations: Row[] }
    expect(conversations[0]).toMatchObject({ channel: 'sms', provider: 'meta' })
    expect(conversations[0]!.relay_reply).toBe(false)
    expect(conversations[0]!.reply_window_ends_at ?? null).toBeNull()
  })

  test('a thread id saved as one channel is refused as another', async () => {
    await post(sms([msg('a', 'inbound', 'hi', T[0]!)]))
    expect((await post({ ...sms([msg('b', 'inbound', 'x', T[1]!)]), channel: 'instagram' })).status).toBe(409)
  })

  test('a texting thread is never started in or taken from the imported copy', async () => {
    await post(sms([msg('a', 'inbound', 'hi', T[0]!)]))
    const { ConversationsRepo } = await import('../repos/conversations-repo')
    expect(await new ConversationsRepo(db, LOC).latestText('c1')).toBeUndefined()
    await db.query(
      "INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id, status) VALUES ('tw',$1,'c1','sms','twilio','sms|+1|+2','open')",
      [LOC],
    )
    expect((await new ConversationsRepo(db, LOC).latestText('c1'))?.id).toBe('tw')
  })

  test('a quiet contact create starts no new-contact automation; a normal one does', async () => {
    const make = (extra: Row) =>
      app.request(`https://x.test/api/loc/${LOC}/contacts`, {
        method: 'POST', headers: auth, body: JSON.stringify({ name: 'Lee', phone: '+15035550199', ...extra }),
      })
    expect((await make({ quiet: true })).status).toBe(201)
    expect(dispatched).toEqual([])
    await db.query("DELETE FROM contacts WHERE name = 'Lee'")
    expect((await make({})).status).toBe(201)
    expect(dispatched).toMatchObject([{ triggerType: 'contact_created' }])
  })
})
