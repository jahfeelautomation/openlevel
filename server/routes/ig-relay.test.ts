import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { sendOutboundMessage } from '../lib/outbound'
import { createSession } from '../lib/session'

// Instagram replies through the relay (workflows/ig-reply-relay/CONTEXT.md). Every name and id here is made up.
// Nothing here talks to Instagram or Beeper: the relay is played by the test.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_ig'
let pg: PGlite
let db: Database
let app: ReturnType<typeof createApp>
let dispatched: unknown[]
type Row = Record<string, any>

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(SCHEMA)
  db = new PgliteDatabase(pg)
}, 120_000)
afterAll(() => pg.close())

beforeEach(async () => {
  dispatched = []
  await db.query('DELETE FROM locations')
  await db.query('DELETE FROM operators')
  await db.query("INSERT INTO locations (id,name,slug) VALUES ($1,'IG Co','igco'),('loc_o','Other','other')", [LOC])
  await db.query(`INSERT INTO operators (id,email,name,role,password_hash) VALUES
    ('own','o@x.test','Owner','owner','x'), ('mem','m@x.test','Member','member','x'), ('agt','a@x.test','Agents','agent','x')`)
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('own',$1),('mem',$1),('agt',$1)", [LOC])
  await db.query(`INSERT INTO contacts (id, location_id, name, tags, custom_fields) VALUES
    ('c1',$1,'Pat','{}','{"instagram_handle":"@pat.handle"}'), ('c2',$1,'sam.handle','{source-instagram}','{}')`, [LOC])
  app = createApp({ db, sessionSecret: 's', webhookSecret: 'w', dispatch: async (e) => void dispatched.push(e) })
})

const headers = (who: string) => ({
  authorization: `Bearer ${createSession({ operatorId: who }, 's')}`, 'content-type': 'application/json',
})
const call = (who: string, method: string, path: string, body?: unknown) =>
  app.request(`https://x.test/api/loc/${LOC}${path}`, { method, headers: headers(who), body: body ? JSON.stringify(body) : undefined })
const importThread = async (contactId = 'c1', threadId = '!chat-1:beeper.local') => {
  const r = await call('own', 'POST', '/conversations/import', {
    contactId, channel: 'instagram', threadId,
    messages: [{ id: `in-${threadId}`, direction: 'inbound', body: 'kit please', at: '2026-12-20T10:00:00Z' }],
  })
  expect(r.status).toBe(200)
  const [conv] = await db.query<Row>('SELECT id FROM conversations WHERE external_id = $1', [`import|${threadId}`])
  return conv!.id as string
}
const reply = (conv: string, body: string, who = 'own', sendKey = `key-${Math.random()}`) =>
  call(who, 'POST', `/conversations/${conv}/messages`, { body, sendKey })
const outbound = () => db.query<Row>("SELECT * FROM messages WHERE direction = 'outbound' ORDER BY created_at, id")

describe('a person replies', () => {
  test('the reply waits as queued, a repeat press saves it once, and nothing is sent or started', async () => {
    const conv = await importThread()
    const first = await reply(conv, 'Here is the kit link', 'own', 'press-0001')
    expect(first.status).toBe(202)
    const again = await reply(conv, 'Here is the kit link', 'own', 'press-0001')
    expect(again.status).toBe(202)
    expect((await again.json()).message.id).toBe((await first.json()).message.id)
    expect((await outbound()).map((m) => [m.status, m.body, m.author_type, m.author_id])).toEqual([
      ['queued', 'Here is the kit link', 'operator', 'own'],
    ])
    expect(await db.query("SELECT 1 FROM timeline_events WHERE type = 'message' AND payload->>'direction' = 'outbound'")).toEqual([])
    expect(dispatched).toEqual([])
    const view = await (await call('mem', 'GET', `/conversations/${conv}`)).json()
    expect(view.conversation.relay_reply).toBe(true)
    expect(view.messages.find((m: Row) => m.direction === 'outbound')).toMatchObject({ status: 'queued', needs_check: false })
  })

  test('an em dash, a photo, an over-long reply and the agents login are refused', async () => {
    const conv = await importThread()
    expect((await reply(conv, 'Thanks \u2014 here it is')).status).toBe(400)
    expect((await reply(conv, 'x'.repeat(1001))).status).toBe(400)
    const photo = await call('own', 'POST', `/conversations/${conv}/messages`, { body: 'look', files: ['f1'] })
    expect(photo.status).toBe(400)
    expect((await reply(conv, 'hello', 'agt')).status).toBe(403)
    expect(await outbound()).toEqual([])
  })

  test('the assistant and the shared send path still refuse Instagram, and a Messenger or webhook thread is unchanged', async () => {
    const conv = await importThread()
    const deps = { sendMessage: vi.fn(async () => ({ externalId: 'x' })) as never, resolveSecret: () => 'token' }
    for (const authorType of ['operator', 'agent'] as const) {
      const r = await sendOutboundMessage(db, LOC, { conversationId: conv, body: 'hi', authorType, authorId: null }, deps)
      expect(r).toMatchObject({ ok: false, status: 409 })
    }
    await db.query(`INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id, status) VALUES
      ('cv_msgr',$1,'c1','messenger','meta','import|m-1','open'), ('cv_hook',$1,'c1','instagram','meta','ig:123','open')`, [LOC])
    expect((await reply('cv_msgr', 'hello')).status).toBe(409)
    expect((await reply('cv_hook', 'hello')).status).toBe(409)
    expect(await outbound()).toEqual([])
  })

  test('a person can cancel a reply until the relay takes it', async () => {
    const conv = await importThread()
    const a = (await (await reply(conv, 'one')).json()).message.id
    const b = (await (await reply(conv, 'two')).json()).message.id
    const cancel = await call('mem', 'POST', `/conversations/${conv}/messages/${a}/cancel`)
    expect(cancel.status).toBe(200)
    expect((await cancel.json()).message).toMatchObject({ status: 'failed', delivery_error: 'Cancelled before it was sent.' })
    expect((await call('agt', 'POST', `/ig-relay/${b}/claim`)).status).toBe(200)
    expect((await call('mem', 'POST', `/conversations/${conv}/messages/${b}/cancel`)).status).toBe(409)
    expect((await call('mem', 'POST', `/conversations/${conv}/messages/${a}/cancel`)).status).toBe(409)
  })
})

describe('the relay', () => {
  test('only the agents login can list, claim or report, and only in its own location', async () => {
    const conv = await importThread()
    const id = (await (await reply(conv, 'hi')).json()).message.id
    for (const who of ['own', 'mem']) {
      expect((await call(who, 'GET', '/ig-relay/queued')).status).toBe(403)
      expect((await call(who, 'POST', `/ig-relay/${id}/claim`)).status).toBe(403)
      expect((await call(who, 'POST', `/ig-relay/${id}/result`, { outcome: 'sent' })).status).toBe(403)
    }
    const elsewhere = await app.request('https://x.test/api/loc/loc_o/ig-relay/queued', { headers: headers('agt') })
    expect(elsewhere.status).toBe(403)
    expect((await outbound())[0]!.status).toBe('queued')
  })

  test('lists queued replies with the chat and the expected handle; listing changes nothing', async () => {
    const one = await importThread('c1', '!chat-1:beeper.local')
    const two = await importThread('c2', '!chat-2:beeper.local')
    await reply(one, 'first')
    await reply(two, 'second')
    const r = await call('agt', 'GET', '/ig-relay/queued')
    expect(r.status).toBe(200)
    const { queued } = await r.json()
    expect(queued.map((q: Row) => [q.thread_id, q.handle, q.body, q.contact_id])).toEqual([
      ['!chat-1:beeper.local', 'pat.handle', 'first', 'c1'],
      ['!chat-2:beeper.local', 'sam.handle', 'second', 'c2'],
    ])
    expect((await outbound()).map((m) => m.status)).toEqual(['queued', 'queued'])
  })

  test('claims once, then a sent result shows it sent with its Beeper id and timeline row', async () => {
    const conv = await importThread()
    const id = (await (await reply(conv, 'Here you go')).json()).message.id
    const claim = await call('agt', 'POST', `/ig-relay/${id}/claim`)
    expect(claim.status).toBe(200)
    expect((await call('agt', 'POST', `/ig-relay/${id}/claim`)).status).toBe(409)
    expect((await (await call('agt', 'GET', '/ig-relay/queued')).json()).queued).toEqual([])
    const done = await call('agt', 'POST', `/ig-relay/${id}/result`, { outcome: 'sent', beeperMessageId: 'bm-1', reason: 'ignored' })
    expect(done.status).toBe(200)
    expect((await done.json()).message).toMatchObject({ status: 'sent', external_id: 'import|bm-1', delivery_error: null })
    const tl = await db.query<Row>("SELECT payload, actor_type, actor_id FROM timeline_events WHERE ref_id = $1", [id])
    expect(tl).toEqual([{ payload: { direction: 'outbound', body: 'Here you go', channel: 'instagram' }, actor_type: 'person', actor_id: 'own' }])
    expect((await call('agt', 'POST', `/ig-relay/${id}/result`, { outcome: 'failed', reason: 'x' })).status).toBe(409)
    // The next import brings Beeper's copy of the same message: it is not shown twice.
    await call('own', 'POST', '/conversations/import', {
      contactId: 'c1', channel: 'instagram', threadId: '!chat-1:beeper.local',
      messages: [{ id: 'bm-1', direction: 'outbound', body: 'Here you go', at: '2026-12-31T10:00:00Z' }],
    })
    expect((await outbound()).length).toBe(1)
  })

  test('a failed or unconfirmed send keeps its reason, and an unconfirmed one asks a person to check', async () => {
    const conv = await importThread()
    const a = (await (await reply(conv, 'one')).json()).message.id
    const b = (await (await reply(conv, 'two')).json()).message.id
    await call('agt', 'POST', `/ig-relay/${a}/claim`)
    await call('agt', 'POST', `/ig-relay/${b}/claim`)
    const limited = 'Instagram is limiting messages from this account right now.'
    expect((await call('agt', 'POST', `/ig-relay/${a}/result`, { outcome: 'failed', reason: limited })).status).toBe(200)
    expect((await call('agt', 'POST', `/ig-relay/${b}/result`, { outcome: 'uncertain', reason: 'Check the thread.' })).status).toBe(200)
    const view = await (await call('own', 'GET', `/conversations/${conv}`)).json()
    const mine = view.messages.filter((m: Row) => m.direction === 'outbound')
    expect(mine.map((m: Row) => [m.body, m.status, m.delivery_error, m.needs_check])).toEqual([
      ['one', 'failed', limited, false],
      ['two', 'uncertain', 'Check the thread.', true],
    ])
    expect(await db.query("SELECT 1 FROM timeline_events WHERE type = 'message' AND payload->>'direction' = 'outbound'")).toEqual([])
    // A person records what happened; the relay can no longer change it.
    expect((await call('own', 'POST', `/conversations/${conv}/messages/${b}/resolve`, { outcome: 'sent' })).status).toBe(200)
    expect((await call('agt', 'POST', `/ig-relay/${b}/result`, { outcome: 'failed', reason: 'x' })).status).toBe(409)
  })

  const importCopy = (id: string, body: string) =>
    call('own', 'POST', '/conversations/import', {
      contactId: 'c1', channel: 'instagram', threadId: '!chat-1:beeper.local',
      messages: [{ id, direction: 'outbound', body, at: '2026-12-31T10:00:00Z' }],
    })
  const outboundEvents = () =>
    db.query<Row>("SELECT ref_id, actor_type FROM timeline_events WHERE type = 'message' AND payload->>'direction' = 'outbound'")

  test('Beeper copy imported before the report: the reply takes its id and shows once', async () => {
    const conv = await importThread()
    const id = (await (await reply(conv, 'hello')).json()).message.id
    await call('agt', 'POST', `/ig-relay/${id}/claim`)
    expect((await importCopy('bm-9', 'hello ')).status).toBe(200)
    const done = await call('agt', 'POST', `/ig-relay/${id}/result`, { outcome: 'sent', beeperMessageId: 'bm-9' })
    expect(done.status).toBe(200)
    expect((await done.json()).message).toMatchObject({ status: 'sent', external_id: 'import|bm-9' })
    expect((await outbound()).map((m) => [m.id, m.author_id])).toEqual([[id, 'own']])
    expect(await outboundEvents()).toEqual([{ ref_id: id, actor_type: 'person' }])
  })

  test('a Beeper copy the import saved as its own row is replaced by the reply, never shown twice', async () => {
    const conv = await importThread()
    const id = (await (await reply(conv, 'hello')).json()).message.id
    await call('agt', 'POST', `/ig-relay/${id}/claim`)
    // Beeper's copy reads differently, so the import could not match it to the reply.
    await importCopy('bm-9', 'hello [Link]')
    expect((await outbound()).length).toBe(2)
    const done = await call('agt', 'POST', `/ig-relay/${id}/result`, { outcome: 'sent', beeperMessageId: 'bm-9' })
    expect(done.status).toBe(200)
    expect((await outbound()).map((m) => [m.id, m.external_id, m.status])).toEqual([[id, 'import|bm-9', 'sent']])
    expect(await outboundEvents()).toEqual([{ ref_id: id, actor_type: 'person' }])
    await importCopy('bm-9', 'hello [Link]')
    expect((await outbound()).length).toBe(1)
  })

  test('an unconfirmed reply that Beeper later shows takes its id and is not shown twice', async () => {
    const conv = await importThread()
    const id = (await (await reply(conv, 'did it come through?')).json()).message.id
    await call('agt', 'POST', `/ig-relay/${id}/claim`)
    await call('agt', 'POST', `/ig-relay/${id}/result`, { outcome: 'uncertain', reason: 'Check the chat.' })
    await importCopy('bm-5', 'did it come through?')
    expect((await outbound()).map((m) => [m.id, m.external_id, m.status])).toEqual([[id, 'import|bm-5', 'uncertain']])
  })

  test('a queued, cancelled or failed reply does not close the thread when the import runs', async () => {
    const conv = await importThread()
    const a = (await (await reply(conv, 'one')).json()).message.id
    await call('own', 'POST', `/conversations/${conv}/messages/${a}/cancel`)
    await reply(conv, 'two')
    await call('own', 'POST', '/conversations/import', {
      contactId: 'c1', channel: 'instagram', threadId: '!chat-1:beeper.local',
      messages: [{ id: 'in-2', direction: 'inbound', body: 'still there?', at: '2026-12-20T11:00:00Z' }],
    })
    const [c] = await db.query<Row>('SELECT status FROM conversations WHERE id = $1', [conv])
    expect(c!.status).toBe('open')
  })

  test('Send marks the alerts before it as dealt with; a message the customer sends while the reply waits stays waiting', async () => {
    const conv = await importThread()
    const alert = (id: string, at: string) =>
      db.query(`INSERT INTO notifications (id, operator_id, location_id, kind, event_key, title, target, created_at)
                VALUES ($1,'own',$2,'message',$1,'New message',$3,$4)`,
      [id, LOC, JSON.stringify({ screen: 'conversation', id: conv }), at])
    await alert('n-before', '2026-12-20T10:00:00Z')
    const id = (await (await reply(conv, 'hello')).json()).message.id
    await alert('n-after', '2099-01-01T00:00:00Z') // the customer writes again while the reply waits
    await call('agt', 'POST', `/ig-relay/${id}/claim`)
    expect((await call('agt', 'POST', `/ig-relay/${id}/result`, { outcome: 'sent', beeperMessageId: 'bm-1' })).status).toBe(200)
    const rows = await db.query<Row>('SELECT id, read_at FROM notifications ORDER BY id')
    expect(rows.map((r) => [r.id, r.read_at !== null])).toEqual([['n-after', false], ['n-before', true]])
  })

  test('the agents login cannot cancel a person’s reply', async () => {
    const conv = await importThread()
    const id = (await (await reply(conv, 'one')).json()).message.id
    expect((await call('agt', 'POST', `/conversations/${conv}/messages/${id}/cancel`)).status).toBe(403)
    expect((await outbound())[0]!.status).toBe('queued')
  })

  test('a reply that is not queued cannot be claimed, and a bad result is refused', async () => {
    const conv = await importThread()
    const id = (await (await reply(conv, 'hello')).json()).message.id
    expect((await call('agt', 'POST', '/ig-relay/nope/claim')).status).toBe(409)
    expect((await call('agt', 'POST', `/ig-relay/${id}/result`, { outcome: 'sent' })).status).toBe(409)
    expect((await call('agt', 'POST', `/ig-relay/${id}/result`, { outcome: 'maybe' })).status).toBe(400)
    expect((await outbound())[0]!.status).toBe('queued')
  })
})
