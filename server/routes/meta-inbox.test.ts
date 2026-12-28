import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import type { Alert } from '../notifications/deliver'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import type { WorkflowEvent } from '../jobs/workflow-dispatcher'
import { sweepMeta } from '../lib/meta-inbox'
import { approveReplyDraft, sendOutboundMessage } from '../lib/outbound'
import { createSession } from '../lib/session'
import type { InboundEvent } from './webhooks-chatwoot'

// Instagram and Messenger in the inbox (workflows/social-inbox/CONTEXT.md). Real SQL and routes; only Meta's HTTP is
// a stand-in. Every id, handle and token here is made up.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_dm'
const OTHER = 'loc_other'
const PAGE = '1000001'
const IG = '1780001'
const PERSON = '5550001'
const APP_SECRET = 'app-secret-not-real'
const PAGE_TOKEN = 'page-token-not-real'
const ORIGIN = 'https://crm.example.test'
const WEBHOOK = `${ORIGIN}/api/public/meta/webhook`
const CALLBACK = `${ORIGIN}/api/public/meta/callback`
const T0 = Date.now() - 60 * 60_000

type Row = Record<string, any>
type Call = { method: string; path: string; url: URL; auth: string | null; body: string }
type Answer = { status?: number; body: unknown }

let pg: PGlite
let db: Database
let calls: Call[]
let graph: Record<string, (c: Call) => Answer | Promise<Answer>>
let inbound: InboundEvent[]
let dispatched: WorkflowEvent[]
let alerts: Alert[]
let app: ReturnType<typeof createApp>

const metaFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input))
  const call: Call = {
    method: init?.method ?? 'GET',
    path: url.pathname.replace(/^\/v\d+\.\d+/, ''),
    url,
    auth: new Headers(init?.headers).get('authorization'),
    body: String(init?.body ?? ''),
  }
  calls.push(call)
  const handler = graph[`${call.method} ${call.path}`]
  const r = handler ? await handler(call) : { status: 404, body: { error: { code: 803, message: 'unknown' } } }
  return new Response(JSON.stringify(r.body), { status: r.status ?? 200 })
}) as typeof fetch

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(SCHEMA)
  db = new PgliteDatabase(pg)
}, 120_000)
afterAll(() => pg.close())

beforeEach(async () => {
  vi.stubEnv('OPENLEVEL_META_APP_ID', '900')
  vi.stubEnv('OPENLEVEL_META_APP_SECRET', APP_SECRET)
  vi.stubEnv('OPENLEVEL_META_VERIFY_TOKEN', 'verify-me')
  vi.stubEnv('OPENLEVEL_META_TOKEN_KEY', Buffer.alloc(32, 7).toString('base64'))
  vi.stubEnv('PUBLIC_APP_URL', ORIGIN)
  calls = []
  graph = {
    [`GET /${PERSON}`]: () => ({ body: { id: PERSON, username: 'pat.example_1', name: 'Pat Example' } }),
    [`GET /${PAGE}/subscribed_apps`]: () => ({ body: { data: [{ id: '900', subscribed_fields: ['messages'] }] } }),
    [`POST /${PAGE}/subscribed_apps`]: () => ({ body: { success: true } }),
  }
  inbound = []
  dispatched = []
  alerts = []
  await db.query('DELETE FROM locations')
  await db.query('DELETE FROM operators')
  await db.query("INSERT INTO locations (id,name,slug) VALUES ($1,'DM Co','dmco'),($2,'Other Co','other')", [LOC, OTHER])
  await db.query(
    "INSERT INTO operators (id,email,name,role,password_hash) VALUES ('own','o@x.test','Owner','owner','x'),('agt','a@x.test','Agents','agent','x'),('own2','o2@x.test','Owner Two','owner','x')",
  )
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('own',$1),('agt',$1),('own2',$2)", [LOC, OTHER])
  app = createApp({
    db,
    sessionSecret: 's',
    webhookSecret: 'w',
    onInbound: async (e) => void inbound.push(e),
    dispatch: async (e) => void dispatched.push(e),
    notify: async (a) => void alerts.push(a),
    metaFetch,
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  // The promise of this slice: OpenLevel reads from Meta and signs a Page up for deliveries. It never sends.
  for (const c of calls) {
    expect(c.path).not.toMatch(/\/messages$/)
    if (c.method !== 'GET') expect(c.path).toMatch(/\/subscribed_apps$/)
  }
})

const as = (who: string | null): Record<string, string> =>
  who ? { authorization: `Bearer ${createSession({ operatorId: who }, 's')}` } : {}
const get = (path: string, who: string | null = 'own') => app.request(`${ORIGIN}/api/loc/${LOC}${path}`, { headers: as(who) })
const send = (method: string, path: string, body: unknown, who = 'own') =>
  app.request(`${ORIGIN}/api/loc/${LOC}${path}`, {
    method,
    headers: { ...as(who), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const sign = (raw: string, secret = APP_SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`
const deliver = (payload: unknown, signature?: string | null, target = app) => {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const sig = signature === undefined ? sign(raw) : signature
  return target.request(WEBHOOK, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(sig ? { 'x-hub-signature-256': sig } : {}) },
    body: raw,
  })
}
const event = (mid: string, text: string, over: Row = {}, message: Row = {}): Row => ({
  sender: { id: PERSON },
  recipient: { id: IG },
  timestamp: T0,
  message: { mid, text, ...message },
  ...over,
})
const ig = (...messaging: Row[]) => ({ object: 'instagram', entry: [{ id: IG, time: T0, messaging }] })
const echo = (mid: string, text: string) =>
  event(mid, text, { sender: { id: IG }, recipient: { id: PERSON }, timestamp: T0 + 1000 }, { is_echo: true })

const rows = (sql: string, p: unknown[] = []) => db.query<Row>(sql, p)
/** [contacts, conversations, messages] across every location. */
const counts = async () => {
  const [r] = await rows(
    'SELECT (SELECT count(*)::int FROM contacts) c, (SELECT count(*)::int FROM conversations) v, (SELECT count(*)::int FROM messages) m',
  )
  return [r!.c, r!.v, r!.m]
}
const json = async (r: Response | Promise<Response>) => (await (await r).json()) as Row
const conversations = async () => (await json(get('/conversations'))).conversations as Row[]
const contact = async (id: string, over: { name?: string; note?: string; tags?: string[]; loc?: string; archived?: boolean } = {}) => {
  const loc = over.loc ?? LOC
  await rows('INSERT INTO contacts (id, location_id, name, tags, archived_at) VALUES ($1,$2,$3,$4,$5)', [
    id, loc, over.name ?? id, over.tags ?? [], over.archived ? new Date() : null,
  ])
  if (over.note) await rows('INSERT INTO contact_notes (id, location_id, contact_id, body) VALUES ($1,$2,$1,$3)', [id, loc, over.note])
}

const PERMISSIONS = ['pages_show_list', 'pages_manage_metadata', 'pages_read_engagement', 'pages_messaging', 'instagram_basic', 'instagram_manage_messages']
const accounts = (...pages: Row[]): typeof graph => ({
  'GET /oauth/access_token': (c) => ({ body: { access_token: c.url.searchParams.has('fb_exchange_token') ? 'long-user' : 'short-user' } }),
  'GET /me/permissions': () => ({ body: { data: PERMISSIONS.map((permission) => ({ permission, status: 'granted' })) } }),
  'GET /me/accounts': () => ({ body: { data: pages } }),
})
const page = (id = PAGE, igId: string | null = IG, name = 'DM Co Page') => ({
  id, name, access_token: PAGE_TOKEN, ...(igId ? { instagram_business_account: { id: igId, username: 'dmco' } } : {}),
})
const start = (who = 'own') => send('POST', '/social-inbox/connect', {}, who)
const startUrl = async () => new URL((await json(start())).url)
const startState = async () => (await startUrl()).searchParams.get('state')!
const finish = (state: string, who: string | null = 'own') =>
  app.request(`${CALLBACK}?${new URLSearchParams({ code: 'the-code', state })}`, { headers: as(who) })
const outcome = (r: Response) => new URL(r.headers.get('location')!).searchParams.get('result')
const connect = async (...pages: Row[]) => {
  Object.assign(graph, accounts(...(pages.length ? pages : [page()])))
  return finish(await startState())
}
const turn = (on: boolean, who = 'own') => send('PUT', '/social-inbox/switch', { on }, who)
const status = () => json(get('/social-inbox'))
/** Connected, switched on, and the call list cleared. */
const live = async () => {
  await connect()
  expect((await turn(true)).status).toBe(200)
  calls = []
}

describe('the webhook door', () => {
  test("answers Meta's challenge only for the right verify token", async () => {
    const ask = (token: string, mode = 'subscribe') =>
      app.request(`${WEBHOOK}?${new URLSearchParams({ 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': '12345' })}`)
    const ok = await ask('verify-me')
    expect([ok.status, await ok.text()]).toEqual([200, '12345'])
    expect((await ask('wrong')).status).toBe(403)
    expect((await ask('verify-me', 'unsubscribe')).status).toBe(403)
    vi.stubEnv('OPENLEVEL_META_VERIFY_TOKEN', '')
    expect((await ask('')).status).toBe(404)
  })

  test('a missing, wrong or changed signature is a 401 and saves nothing', async () => {
    await live()
    const raw = JSON.stringify(ig(event('m1', 'hello')))
    expect((await deliver(raw, null)).status).toBe(401)
    expect((await deliver(raw, sign(raw, 'other-secret'))).status).toBe(401)
    expect((await deliver(raw.replace('hello', 'hacked'), sign(raw))).status).toBe(401)
    expect((await deliver(raw, 'sha256=zz')).status).toBe(401)
    expect(await counts()).toEqual([0, 0, 0])
  })

  test('with no app secret set the webhook is a 404, even signed with an empty secret', async () => {
    await live()
    vi.stubEnv('OPENLEVEL_META_APP_SECRET', '')
    const raw = JSON.stringify(ig(event('m1', 'hello')))
    expect((await deliver(raw, sign(raw, ''))).status).toBe(404)
    expect(await counts()).toEqual([0, 0, 0])
  })

  test('a signed body that is not a message changes nothing and is still a 200', async () => {
    await live()
    const read = { sender: { id: PERSON }, recipient: { id: IG }, timestamp: T0, read: { mid: 'x' } }
    for (const body of ['not json', '[]', 'null', '{"object":"instagram"}', '{"object":"user","entry":[]}', JSON.stringify(ig(read))]) {
      expect((await deliver(body)).status).toBe(200)
    }
    expect(await counts()).toEqual([0, 0, 0])
  })
})

describe('the switch', () => {
  test('starts off, and while off a signed message saves nothing', async () => {
    await connect()
    expect((await status()).on).toBe(false)
    expect((await deliver(ig(event('m1', 'hello')))).status).toBe(200)
    expect(await counts()).toEqual([0, 0, 0])
  })

  test('only an owner turns it on, and turning it off stops the next message', async () => {
    await connect()
    expect((await turn(true, 'agt')).status).toBe(403)
    expect((await turn(true)).status).toBe(200)
    await deliver(ig(event('m1', 'one')))
    expect((await turn(false)).status).toBe(200)
    await deliver(ig(event('m2', 'two')))
    expect((await counts())[2]).toBe(1)
  })

  test('cannot be turned on before a Page is connected', async () => {
    expect((await turn(true)).status).toBe(409)
    expect((await status()).on).toBe(false)
  })
})

describe('receiving', () => {
  test("an Instagram message lands in the right location with its contact, handle and Meta's own time", async () => {
    await live()
    expect((await deliver(ig(event('m1', 'Hi, how do I start?')))).status).toBe(200)
    const [m] = await rows('SELECT * FROM messages')
    expect(m).toMatchObject({
      location_id: LOC, direction: 'inbound', channel: 'instagram', provider: 'meta', body: 'Hi, how do I start?', status: 'received',
    })
    expect(new Date(m!.created_at).getTime()).toBe(T0)
    const [v, ...rest] = await conversations()
    expect(rest).toEqual([])
    expect(v).toMatchObject({ channel: 'instagram', handle: 'pat.example_1', contact_name: 'Pat Example' })
    expect(new Date(v!.reply_window_ends_at).getTime()).toBe(T0 + 24 * 3600_000)
    expect((await json(get(`/conversations/${v!.id}`))).conversation).toMatchObject({
      handle: 'pat.example_1', reply_window_ends_at: v!.reply_window_ends_at,
    })
    // The contact page shows it too.
    expect((await rows("SELECT contact_id FROM timeline_events WHERE type = 'message'"))[0]!.contact_id).toBe(m!.contact_id)
    // The lookup carried the Page's token in a header, never in the address.
    expect(calls[0]!.auth).toBe(`Bearer ${PAGE_TOKEN}`)
    expect(calls[0]!.url.href).not.toContain(PAGE_TOKEN)
  })

  test("a Messenger message is filed by Page id with the person's name", async () => {
    await live()
    graph[`GET /${PERSON}`] = () => ({ body: { id: PERSON, first_name: 'Sam', last_name: 'Sample' } })
    await deliver({ object: 'page', entry: [{ id: PAGE, messaging: [event('f1', 'Hello', { recipient: { id: PAGE } })] }] })
    expect(await rows('SELECT v.channel, c.name, c.source FROM conversations v JOIN contacts c ON c.id = v.contact_id')).toEqual([
      { channel: 'messenger', name: 'Sam Sample', source: 'messenger' },
    ])
  })

  // PGlite runs one query at a time, so the "at the same time" tests here cover interleaved requests, not two database
  // connections. For those the row lock and the unique indexes are what hold.
  test('the same message id twice, or at the same time, is saved once', async () => {
    await live()
    await Promise.all([deliver(ig(event('m1', 'hello'))), deliver(ig(event('m1', 'hello')))])
    await deliver(ig(event('m1', 'hello')))
    expect(await counts()).toEqual([1, 1, 1])
    expect(await rows("SELECT 1 FROM timeline_events WHERE type = 'message'")).toHaveLength(1)
  })

  test('several people and messages in one delivery are all saved', async () => {
    await live()
    graph['GET /5550002'] = () => ({ body: { id: '5550002', username: 'second' } })
    await deliver({
      object: 'instagram',
      entry: [
        { id: IG, messaging: [event('m1', 'a'), event('m2', 'b', { timestamp: T0 + 1000 })] },
        { id: IG, messaging: [event('m3', 'c', { sender: { id: '5550002' } })] },
      ],
    })
    expect(await counts()).toEqual([2, 2, 3])
  })

  test("an account no location connected is ignored, and one location never gets another's message", async () => {
    await live()
    await deliver({ object: 'instagram', entry: [{ id: '999', messaging: [event('m1', 'lost', { recipient: { id: '999' } })] }] })
    expect(await counts()).toEqual([0, 0, 0])
    await deliver(ig(event('m2', 'mine')))
    expect(await rows('SELECT DISTINCT location_id FROM messages')).toEqual([{ location_id: LOC }])
  })

  test('messages that arrive out of order keep the newest one as the latest', async () => {
    await live()
    await deliver(ig(event('new', 'second', { timestamp: T0 + 5000 })))
    await deliver(ig(event('old', 'first')))
    const [c] = await rows('SELECT v.last_message_at, m.external_id FROM conversations v JOIN messages m ON m.id = v.latest_inbound_id')
    expect(c!.external_id).toBe('new')
    expect(new Date(c!.last_message_at).getTime()).toBe(T0 + 5000)
    expect(new Date((await conversations())[0]!.reply_window_ends_at).getTime()).toBe(T0 + 5000 + 24 * 3600_000)
  })

  test('a reply typed in the Instagram app shows as ours, and does not extend the reply window', async () => {
    await live()
    await deliver(ig(event('m1', 'hello')))
    await deliver(ig(echo('e1', 'Hi Pat!')))
    expect((await rows("SELECT direction, status, body FROM messages WHERE external_id = 'e1'"))[0]).toEqual({
      direction: 'outbound', status: 'sent', body: 'Hi Pat!',
    })
    expect(new Date((await conversations())[0]!.reply_window_ends_at).getTime()).toBe(T0 + 24 * 3600_000)
  })

  test('our own message to someone who never wrote makes no contact and no conversation', async () => {
    await live()
    await deliver(ig(echo('e1', 'Hi there')))
    expect(await counts()).toEqual([0, 0, 0])
  })

  test("a message with no words says what was sent, and a customer's unsend removes the words", async () => {
    await live()
    await deliver(ig(event('p1', '', {}, { text: undefined, attachments: [{ type: 'image', payload: { url: 'https://cdn.example.test/x' } }] })))
    expect((await rows('SELECT body FROM messages'))[0]!.body).toBe('[Photo]')
    await deliver(ig(event('m2', 'my private number')))
    await deliver(ig(event('m2', '', {}, { text: undefined, is_deleted: true })))
    expect((await rows("SELECT body FROM messages WHERE external_id = 'm2'"))[0]!.body).toBe('[Message deleted by the sender]')
    expect(JSON.stringify(await rows('SELECT * FROM timeline_events'))).not.toContain('private number')
  })

  test('text Postgres cannot store is cleaned instead of failing the delivery', async () => {
    await live()
    expect((await deliver(ig(event('m1', 'a\u0000b')))).status).toBe(200)
    expect((await rows('SELECT body FROM messages'))[0]!.body).toBe('ab')
  })

  test('a message handed to another app first (standby) is still shown', async () => {
    await live()
    await deliver({ object: 'instagram', entry: [{ id: IG, standby: [event('s1', 'hello')] }] })
    expect((await counts())[2]).toBe(1)
  })

  test('alerts the team once, by name, however often it is delivered', async () => {
    await live()
    await deliver(ig(event('m1', 'hello')))
    await deliver(ig(event('m1', 'hello')))
    const [chat] = await conversations()
    expect(alerts).toMatchObject([{ locationId: LOC, kind: 'message', body: 'hello', target: { screen: 'conversation', id: chat!.id } }])
    expect(alerts[0]!.title).toContain('Pat Example')
  })

  test('a reply we sent from Instagram itself alerts nobody', async () => {
    await live()
    await deliver(ig(event('m0', 'hello')))
    alerts = []
    await deliver(ig(echo('m1', 'on my way')))
    expect((await counts())[2]).toBe(2)
    expect(alerts).toEqual([])
  })

  test('an alert that cannot be raised does not make Meta send the message again', async () => {
    await live()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const target = createApp({
      db, sessionSecret: 's', webhookSecret: 'w', metaFetch, notify: async () => { throw new Error('queue down') },
    })
    expect((await deliver(ig(event('m1', 'hello')), undefined, target)).status).toBe(200)
    expect(quiet).toHaveBeenCalledWith('Could not raise an alert:', expect.anything())
    quiet.mockRestore()
  })

  test('the messages that were saved still alert when another one hits a database error', async () => {
    await live()
    const flaky: Database = {
      query: (sql, p) =>
        sql.includes('INSERT INTO messages') && JSON.stringify(p).includes('m_bad') ? Promise.reject(new Error('db down')) : db.query(sql, p),
    }
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const target = createApp({ db: flaky, sessionSecret: 's', webhookSecret: 'w', metaFetch, notify: async (a) => void alerts.push(a) })
    expect((await deliver(ig(event('m_bad', 'bad'), event('m2', 'good')), undefined, target)).status).toBe(500)
    quiet.mockRestore()
    expect(alerts).toMatchObject([{ kind: 'message', body: 'good' }])
  })

  test('starts no assistant draft and no automation', async () => {
    await live()
    await deliver(ig(event('m1', 'hello')))
    expect((await counts())[2]).toBe(1)
    expect([inbound, dispatched]).toEqual([[], []])
    expect(await rows('SELECT 1 FROM reply_drafts')).toHaveLength(0)
  })

  test('an operator cannot ask the assistant for a draft either, and no AI call is made', async () => {
    await live()
    await deliver(ig(event('m1', 'hello')))
    vi.stubEnv('DMCO_ANTHROPIC_API_KEY', 'stub')
    const createMessage = vi.fn(async () => ({ stopReason: 'end_turn' as const, content: [{ type: 'text' as const, text: 'Hi' }] }))
    const drafting = createApp({ db, sessionSecret: 's', webhookSecret: 'w', claude: { createMessage }, metaFetch })
    const [chat] = await conversations()
    const r = await drafting.request(`${ORIGIN}/api/loc/${LOC}/conversations/${chat!.id}/draft`, { method: 'POST', headers: as('own') })
    expect(r.status).toBe(409)
    expect((await json(r)).error).toMatch(/Instagram or Messenger app/)
    expect(createMessage).not.toHaveBeenCalled()
    expect(await rows('SELECT 1 FROM reply_drafts')).toHaveLength(0)
  })

  test('a message that can never be saved is not asked for again, and the others in the delivery are kept', async () => {
    await live()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    // Too long for the index that keeps message ids unique, however often Meta sends it.
    const tooLong = randomBytes(12_000).toString('base64')
    const r = await deliver(ig(event(tooLong, 'bad'), event('m2', 'good')))
    expect(quiet).toHaveBeenCalled()
    quiet.mockRestore()
    expect(r.status).toBe(200)
    expect(await rows('SELECT body FROM messages')).toEqual([{ body: 'good' }])
  })

  test('when the database fails, Meta is told to try again', async () => {
    await live()
    const broken: Database = {
      query: (sql, p) => (sql.includes('INSERT INTO messages') ? Promise.reject(new Error('db down')) : db.query(sql, p)),
    }
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failing = createApp({ db: broken, sessionSecret: 's', webhookSecret: 'w', metaFetch })
    expect((await deliver(ig(event('m1', 'hello')), undefined, failing)).status).toBe(500)
    quiet.mockRestore()
    expect((await deliver(ig(event('m1', 'hello')))).status).toBe(200)
    expect(await counts()).toEqual([1, 1, 1])
  })
})

describe('matching the contact', () => {
  const linked = async () => (await rows('SELECT contact_id FROM conversations'))[0]?.contact_id

  test.each([
    '@pat.example_1 on Instagram. Asked how to start.',
    '@pat.example_1 on Instagram, we messaged Dec 20, 2026, no reply yet',
    '@pat.example_1 commented on Instagram Dec 20, 2026: "me"',
    '@Pat.Example\\_1 on Instagram',
    'Met at the fair\n@pat.example_1 on Instagram',
  ])('uses the contact whose note says %j', async (note) => {
    await live()
    await contact('c_known', { name: 'Pat', note })
    await deliver(ig(event('m1', 'hello')))
    expect(await linked()).toBe('c_known')
    expect((await counts())[0]).toBe(1)
  })

  test.each([
    '@pat.example_10 on Instagram',
    '@xpat.example_1 on Instagram',
    '@patXexample_1 on Instagram',
    '@pat.example_1 on TikTok',
    'Sent to us by @pat.example_1 on Instagram',
  ])('does not mistake the note %j for this person', async (note) => {
    await live()
    await contact('c_wrong', { note })
    await deliver(ig(event('m1', 'hello')))
    expect(await linked()).toBeTruthy()
    expect(await linked()).not.toBe('c_wrong')
  })

  test('uses a contact from Instagram whose name is the handle, but not a same-named contact from elsewhere', async () => {
    await live()
    await contact('c_plain', { name: 'pat.example_1' })
    await contact('c_tagged', { name: 'pat.example_1', tags: ['source-instagram'] })
    await deliver(ig(event('m1', 'hello')))
    expect(await linked()).toBe('c_tagged')
  })

  test('never matches a contact in another location', async () => {
    await live()
    await contact('c_other', { note: '@pat.example_1 on Instagram', loc: OTHER })
    await deliver(ig(event('m1', 'hello')))
    expect(await linked()).toBeTruthy()
    expect(await linked()).not.toBe('c_other')
  })

  test('an archived contact is used rather than duplicated, but a live one wins', async () => {
    await live()
    await contact('c_old', { note: '@pat.example_1 on Instagram', archived: true })
    await deliver(ig(event('m1', 'hello')))
    expect(await linked()).toBe('c_old')
    await rows('DELETE FROM conversations')
    await rows('DELETE FROM meta_people')
    await contact('c_live', { note: '@pat.example_1 on Instagram' })
    await deliver(ig(event('m2', 'hello')))
    expect(await linked()).toBe('c_live')
  })

  test('the saved Meta id decides from then on, even after the note and the handle change', async () => {
    await live()
    await contact('c_known', { note: '@pat.example_1 on Instagram' })
    await deliver(ig(event('m1', 'hello')))
    await rows('DELETE FROM contact_notes')
    graph[`GET /${PERSON}`] = () => ({ body: { id: PERSON, username: 'renamed' } })
    await deliver(ig(event('m2', 'again')))
    expect(await rows('SELECT DISTINCT contact_id FROM messages')).toEqual([{ contact_id: 'c_known' }])
    expect((await counts())[0]).toBe(1)
  })

  test('a new contact carries the same handle note, so the next import finds it', async () => {
    await live()
    await deliver(ig(event('m1', 'hello')))
    expect(await rows('SELECT name, source, tags FROM contacts')).toEqual([
      { name: 'Pat Example', source: 'instagram', tags: ['source-instagram'] },
    ])
    expect((await rows('SELECT body FROM contact_notes'))[0]!.body).toBe('@pat.example_1 on Instagram')
  })

  test('several first messages at once make one contact', async () => {
    await live()
    await Promise.all(['a', 'b', 'c', 'd'].map((id) => deliver(ig(event(id, id)))))
    expect(await counts()).toEqual([1, 1, 4])
  })

  test('when Meta cannot say who it is, the message shows with no guessed contact, and a later try links it', async () => {
    await live()
    await contact('c_known', { note: '@pat.example_1 on Instagram' })
    const answer = graph[`GET /${PERSON}`]!
    graph[`GET /${PERSON}`] = () => ({ status: 500, body: { error: { code: 2, message: 'try later' } } })
    expect((await deliver(ig(event('m1', 'hello')))).status).toBe(200)
    expect(await counts()).toEqual([1, 1, 1])
    expect(await linked()).toBeNull()
    graph[`GET /${PERSON}`] = answer
    await sweepMeta({ db, fetchImpl: metaFetch })
    expect(await linked()).toBe('c_known')
    expect(await rows('SELECT DISTINCT contact_id FROM messages')).toEqual([{ contact_id: 'c_known' }])
    expect(await rows("SELECT DISTINCT contact_id FROM timeline_events WHERE type = 'message'")).toEqual([{ contact_id: 'c_known' }])
    expect((await counts())[0]).toBe(1)
  })
})

describe('nothing is sent', () => {
  test('a person, the assistant and an approved draft are all refused, even with Chatwoot set up', async () => {
    await live()
    await deliver(ig(event('m1', 'hello')))
    await rows("INSERT INTO channel_links (id, location_id, provider, inbox_id, config) VALUES ('l1',$1,'chatwoot','1',$2)", [
      LOC, JSON.stringify({ baseUrl: 'https://chat.example.test', accountId: '1', tokenSecretName: 'x' }),
    ])
    const [v] = await rows('SELECT id, latest_inbound_id FROM conversations')
    const sendMessage = vi.fn(async () => ({ externalId: 'x' }))
    const deps = { sendMessage: sendMessage as never, resolveSecret: () => 'token' }
    for (const authorType of ['operator', 'agent'] as const) {
      const r = await sendOutboundMessage(db, LOC, { conversationId: v!.id, body: 'hi', authorType, authorId: null }, deps)
      expect(r).toMatchObject({ ok: false, status: 409 })
      expect(JSON.stringify(r)).toContain('Instagram')
    }
    await rows("INSERT INTO reply_drafts (id, location_id, conversation_id, inbound_message_id, draft_text) VALUES ('d1',$1,$2,$3,'hi')", [
      LOC, v!.id, v!.latest_inbound_id,
    ])
    const approved = await approveReplyDraft(db, LOC, { conversationId: v!.id, draftId: 'd1', text: 'hi', operatorId: 'own' }, deps)
    expect(approved.ok).toBe(false)
    expect(sendMessage).not.toHaveBeenCalled()
    expect((await counts())[2]).toBe(1)
  })
})

describe('Connect Facebook', () => {
  test('only an owner can start, and the sign-in address asks to read messages and holds no secret', async () => {
    expect((await start('agt')).status).toBe(403)
    const url = await startUrl()
    expect(url.origin + url.pathname).toMatch(/^https:\/\/www\.facebook\.com\/v\d+\.\d+\/dialog\/oauth$/)
    expect(url.searchParams.get('client_id')).toBe('900')
    expect(url.searchParams.get('redirect_uri')).toBe(CALLBACK)
    expect(url.searchParams.get('scope')).toContain('instagram_manage_messages')
    expect(url.href).not.toContain(APP_SECRET)
  })

  test('says so when the server settings are not there', async () => {
    vi.stubEnv('OPENLEVEL_META_TOKEN_KEY', 'too-short')
    expect((await start()).status).toBe(409)
    expect((await status()).configured).toBe(false)
  })

  test('one Page connects by itself: signed up for messages, token encrypted, and never shown', async () => {
    const r = await connect()
    expect([r.status, r.headers.get('location')]).toEqual([302, `${ORIGIN}/settings/social-inbox?result=connected`])
    expect(calls.some((c) => c.method === 'POST' && c.path === `/${PAGE}/subscribed_apps`)).toBe(true)
    const s = await status()
    expect(s.connection).toMatchObject({ page_name: 'DM Co Page', ig_username: 'dmco', state: 'ok' })
    expect(JSON.stringify(s)).not.toContain(PAGE_TOKEN)
    expect(JSON.stringify(await rows('SELECT * FROM meta_connections'))).not.toContain(PAGE_TOKEN)
  })

  test('keeps the fields the Page already sends this app, so another tool on it does not lose any', async () => {
    graph[`GET /${PAGE}/subscribed_apps`] = () => ({
      body: { data: [{ id: '900', subscribed_fields: ['feed', 'messages'] }, { id: '901', subscribed_fields: ['leadgen'] }] },
    })
    await connect()
    const fields = JSON.parse(calls.find((c) => c.method === 'POST')!.body).subscribed_fields as string[]
    expect([...fields].sort()).toEqual(['feed', 'message_echoes', 'messages'])
  })

  test("does not change the Page's sign-up when its current fields cannot be read", async () => {
    graph[`GET /${PAGE}/subscribed_apps`] = () => ({ status: 500, body: { error: { code: 2, message: 'later' } } })
    expect(outcome(await connect())).toBe('failed')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  test('several Pages: the owner picks one, and nothing connects before that', async () => {
    expect(outcome(await connect(page(), page('1000002', null, 'Second Page')))).toBe('choose')
    expect(await status()).toMatchObject({
      connection: null,
      choices: [
        { page_id: PAGE, page_name: 'DM Co Page', ig_username: 'dmco' },
        { page_id: '1000002', page_name: 'Second Page', ig_username: null },
      ],
    })
    expect((await send('POST', '/social-inbox/choose', { pageId: PAGE }, 'agt')).status).toBe(403)
    expect((await send('POST', '/social-inbox/choose', { pageId: '777' })).status).toBe(404)
    expect((await send('POST', '/social-inbox/choose', { pageId: PAGE })).status).toBe(200)
    expect(await status()).toMatchObject({ connection: { page_name: 'DM Co Page' }, choices: [] })
  })

  test("the return is refused for a changed, expired or someone else's sign-in", async () => {
    Object.assign(graph, accounts(page()))
    const state = await startState()
    expect(outcome(await finish(`${state}x`))).toBe('failed')
    expect(outcome(await finish(state, null))).toBe('failed')
    expect(outcome(await finish(state, 'own2'))).toBe('failed')
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] })
    expect(outcome(await finish(state))).toBe('failed')
    vi.useRealTimers()
    expect(calls).toHaveLength(0)
    expect((await status()).connection).toBeNull()
  })

  test('cancelling or leaving out a permission connects nothing', async () => {
    const cancelled = await app.request(`${CALLBACK}?${new URLSearchParams({ error: 'access_denied', state: await startState() })}`, { headers: as('own') })
    expect(outcome(cancelled)).toBe('cancelled')
    Object.assign(graph, accounts(page()))
    graph['GET /me/permissions'] = () => ({
      body: { data: [{ permission: 'pages_show_list', status: 'granted' }, { permission: 'instagram_manage_messages', status: 'declined' }] },
    })
    expect(outcome(await finish(await startState()))).toBe('permissions')
    expect((await status()).connection).toBeNull()
  })

  test('a Page another location already connected is refused', async () => {
    await connect()
    await rows('UPDATE meta_connections SET location_id = $1', [OTHER])
    expect(outcome(await connect())).toBe('taken')
    expect((await status()).connection).toBeNull()
  })

  test('disconnecting forgets the token, switches it off, and keeps the messages', async () => {
    await live()
    await deliver(ig(event('m1', 'hello')))
    expect((await send('DELETE', '/social-inbox', {}, 'agt')).status).toBe(403)
    expect((await send('DELETE', '/social-inbox', {})).status).toBe(200)
    expect(await status()).toMatchObject({ on: false, connection: null })
    expect(await rows('SELECT 1 FROM meta_connections')).toHaveLength(0)
    expect((await counts())[2]).toBe(1)
  })
})

test('someone Meta will not name is not looked up again on every message', async () => {
  await live()
  graph[`GET /${PERSON}`] = () => ({ status: 400, body: { error: { code: 100, message: 'no profile' } } })
  for (const id of ['a', 'b', 'c', 'd', 'e']) await deliver(ig(event(id, id)))
  expect((await counts())[2]).toBe(5)
  expect(calls.filter((c) => c.path === `/${PERSON}`)).toHaveLength(2)
})

describe('a broken connection', () => {
  const expired = () => ({ status: 400, body: { error: { code: 190, message: 'Session has expired' } } })
  const checkNow = async () => (await json(send('POST', '/social-inbox/check', {}))).connection

  test('shows as broken when Meta refuses the token during a lookup, and the message is still kept', async () => {
    await live()
    graph[`GET /${PERSON}`] = expired
    await deliver(ig(event('m1', 'hello')))
    expect((await status()).connection).toMatchObject({ state: 'broken', problem: 'signin' })
    expect((await counts())[2]).toBe(1)
  })

  test('Check now finds an expired sign-in or a Page no longer signed up, and clears once fixed', async () => {
    await live()
    const path = `GET /${PAGE}/subscribed_apps`
    const ok = graph[path]!
    graph[path] = expired
    expect(await checkNow()).toMatchObject({ state: 'broken', problem: 'signin' })
    graph[path] = () => ({ body: { data: [] } })
    expect(await checkNow()).toMatchObject({ state: 'broken', problem: 'not_signed_up' })
    graph[path] = ok
    expect(await checkNow()).toMatchObject({ state: 'ok', problem: null })
  })

  test('a passing hiccup at Meta is not called broken', async () => {
    await live()
    graph[`GET /${PAGE}/subscribed_apps`] = () => ({ status: 500, body: { error: { code: 2, message: 'later' } } })
    expect(await checkNow()).toMatchObject({ state: 'ok' })
  })

  test('after a hiccup the background check waits its hour instead of asking every round', async () => {
    await live()
    await rows("UPDATE meta_connections SET checked_at = now() - interval '2 hours'")
    graph[`GET /${PAGE}/subscribed_apps`] = () => ({ status: 500, body: { error: { code: 2, message: 'later' } } })
    await sweepMeta({ db, fetchImpl: metaFetch })
    await sweepMeta({ db, fetchImpl: metaFetch })
    expect(calls).toHaveLength(1)
    expect((await status()).connection.state).toBe('ok')
  })

  test('a check with no clear answer does not hide a problem found while it was waiting', async () => {
    await live()
    graph[`GET /${PAGE}/subscribed_apps`] = async () => {
      await rows("UPDATE meta_connections SET problem = 'signin'")
      return { status: 500, body: { error: { code: 2, message: 'later' } } }
    }
    expect(await checkNow()).toMatchObject({ state: 'broken', problem: 'signin' })
  })

  test('the background check finds it without anyone asking, and leaves a switched-off location alone', async () => {
    await live()
    await rows("UPDATE meta_connections SET checked_at = now() - interval '2 hours'")
    graph[`GET /${PAGE}/subscribed_apps`] = expired
    await turn(false)
    await sweepMeta({ db, fetchImpl: metaFetch })
    expect(calls).toHaveLength(0)
    await turn(true)
    await sweepMeta({ db, fetchImpl: metaFetch })
    expect((await status()).connection.state).toBe('broken')
  })

  test("a token saved for one location cannot be opened as another's", async () => {
    await live()
    await rows('UPDATE meta_connections SET location_id = $1', [OTHER])
    await rows(`UPDATE locations SET settings = '{"social_inbox":{"on":true}}' WHERE id = $1`, [OTHER])
    await deliver(ig(event('m1', 'hello')))
    expect(calls).toHaveLength(0)
    expect((await rows('SELECT problem FROM meta_connections'))[0]!.problem).toBe('token')
  })
})
