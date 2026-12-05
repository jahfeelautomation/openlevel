import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { seedDatabase } from '../../db/seed'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
const LOC = 'loc_test'
const OTHER = 'loc_other'

/** The provider. Every test replaces the network, so nothing can really be sent. */
const provider = vi.fn<(to: string, signal?: AbortSignal | null) => Promise<Response>>()
const accepted = () => new Response(JSON.stringify({ messageId: 'm1', sid: 's1' }), { status: 201 })

beforeEach(() => {
  vi.stubEnv('TEST_BREVO_API_KEY', 'stub')
  vi.stubEnv('TEST_TWILIO_ACCOUNT_SID', 'stub')
  vi.stubEnv('TEST_TWILIO_AUTH_TOKEN', 'stub')
  provider.mockReset()
  provider.mockImplementation(async () => accepted())
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = String(init.body)
    const to = body.startsWith('{') ? JSON.parse(body).to[0].email : new URLSearchParams(body).get('To')
    return provider(to, init.signal)
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

interface Row {
  contact_id: string
  status: string
  detail: string | null
  address: string | null
}

/** Real app, SQL, provider lookup and adapters. Only the network is a stand-in. */
async function setup(sending: unknown = { emailProvider: 'brevo', fromEmail: 'from@example.test', smsProvider: 'twilio', smsFrom: '+15550100' }) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  for (const id of [LOC, OTHER]) {
    await db.query('INSERT INTO locations (id, name, slug, settings) VALUES ($1,$1,$2,$3)', [
      id,
      id === LOC ? 'test' : 'other',
      JSON.stringify({ sending }),
    ])
  }
  await db.query(
    "INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op1','op1@example.test','Op','owner','x')",
  )
  for (const id of [LOC, OTHER]) {
    await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op1',$1)", [id])
  }

  const app = createApp({ db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false, sendTimeoutMs: 50 })
  const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op1' }, SECRET)}`
  const call = async (method: string, path: string, body?: unknown, loc = LOC) => {
    const res = await app.request(`/api/loc/${loc}/campaigns${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  const contact = (id: string, over: { emails?: string[]; phones?: string[]; tags?: string[] } = {}) =>
    db.query('INSERT INTO contacts (id, location_id, name, emails, phones, tags) VALUES ($1,$2,$1,$3,$4,$5)', [
      id,
      LOC,
      over.emails ?? [`${id}@example.test`],
      over.phones ?? [],
      over.tags ?? [],
    ])
  const draft = async (over: object = {}) =>
    (await call('POST', '', { name: 'Offer', channel: 'email', body: 'Hi', ...over })).json.campaign.id as string
  const send = (id: string, loc = LOC) => call('POST', `/${id}/send`, undefined, loc)
  const status = async (id: string) =>
    (await db.query<{ status: string }>('SELECT status FROM campaigns WHERE id=$1', [id]))[0]?.status
  const rows = async (id: string) =>
    Object.fromEntries(
      (await db.query<Row>('SELECT * FROM campaign_recipients WHERE campaign_id=$1', [id])).map((r) => [r.contact_id, r]),
    )
  return { db, call, contact, draft, send, status, rows }
}

const sentTo = () => provider.mock.calls.map(([to]) => to).sort()

test('two sends at once start the campaign once', async () => {
  const t = await setup()
  await t.contact('ann')
  await t.contact('bob')
  const id = await t.draft()

  const results = await Promise.all([t.send(id), t.send(id)])

  expect(sentTo()).toEqual(['ann@example.test', 'bob@example.test'])
  expect(results.map((r) => r.status).sort()).toEqual([200, 409])
})

test('if results cannot be saved after messages go out, sending again does not repeat them', async () => {
  const t = await setup()
  await t.contact('ann')
  await t.contact('bob')
  const id = await t.draft()
  const query = t.db.query.bind(t.db)
  let broken = false
  t.db.query = (async (sql: string, params?: unknown[]) => {
    if (broken && /^\s*(WITH|INSERT|UPDATE)/i.test(sql)) throw new Error('database is down')
    return query(sql, params)
  }) as Database['query']
  provider.mockImplementation(async () => {
    broken = true
    return accepted()
  })

  expect((await t.send(id)).status).toBe(500)
  const first = sentTo()
  broken = false
  provider.mockImplementation(async () => accepted())
  await t.send(id)

  expect(sentTo()).toEqual(first)
})

test('every recipient is saved, and the current one is sending, before the provider is called', async () => {
  const t = await setup()
  for (const c of ['ann', 'bob', 'cy']) await t.contact(c)
  const id = await t.draft()
  const seen: string[][] = []
  provider.mockImplementation(async () => {
    seen.push(Object.values(await t.rows(id)).map((r) => r.status).sort())
    return accepted()
  })

  expect((await t.send(id)).status).toBe(200)

  expect(seen).toEqual([
    ['sending', 'waiting', 'waiting'],
    ['sending', 'sent', 'waiting'],
    ['sending', 'sent', 'sent'],
  ])
  expect(await t.status(id)).toBe('sent')
})

test('contacts who share an address get one message between them', async () => {
  const t = await setup()
  await t.contact('ann', { emails: ['Ann@Example.test'], phones: ['(678) 555-0188'] })
  await t.contact('ann2', { emails: [' ann@example.test '], phones: ['+16785550188'] })

  for (const channel of ['email', 'sms']) {
    provider.mockClear()
    const id = await t.draft({ channel })
    const res = await t.send(id)
    expect(provider).toHaveBeenCalledTimes(1)
    expect(res.json.delivery).toMatchObject({ sent: 1, skipped: 1 })
    expect(Object.values(await t.rows(id)).map((r) => [r.status, r.detail])).toContainEqual([
      'skipped',
      'another contact has the same address or number',
    ])
  }
})

test('the database refuses a second message to the same address in one campaign', async () => {
  const t = await setup()
  const id = await t.draft()
  const insert = (row: string, key: string | null) =>
    t.db.query('INSERT INTO campaign_recipients (id, location_id, campaign_id, send_key) VALUES ($1,$2,$3,$4)', [
      row,
      LOC,
      id,
      key,
    ])
  // Rows saved before this rule have no key, so duplicates among them stay valid.
  await insert('old1', null)
  await insert('old2', null)
  await insert('new1', 'ann@example.test')
  await expect(insert('new2', 'ann@example.test')).rejects.toThrow(/unique/i)
})

test('the schema can be applied again over old campaigns with repeated contacts', async () => {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  // Go back to the table as it was before this change, with a repeated contact in it.
  await pg.exec(`
    ALTER TABLE campaign_recipients DROP COLUMN IF EXISTS send_key, DROP COLUMN IF EXISTS address,
      DROP COLUMN IF EXISTS detail;
    INSERT INTO locations (id, name, slug) VALUES ('l','l','l');
    INSERT INTO campaigns (id, location_id, name, body) VALUES ('c','l','c','x');
    INSERT INTO contacts (id, location_id) VALUES ('p','l');
    INSERT INTO campaign_recipients (id, location_id, campaign_id, contact_id) VALUES ('a','l','c','p'),('b','l','c','p');
  `)

  await pg.exec(SCHEMA)
  await pg.exec(SCHEMA)

  expect((await pg.query('SELECT send_key FROM campaign_recipients')).rows).toEqual([
    { send_key: null },
    { send_key: null },
  ])
})

test.each([
  ['a clear rejection', 'failed', async () => new Response('{}', { status: 400 })],
  ['a server error', 'uncertain', async () => new Response('{}', { status: 500 })],
  ['a lost connection', 'uncertain', async () => Promise.reject(new TypeError('fetch failed'))],
  ['a success with no message id', 'uncertain', async () => new Response('{}', { status: 201 })],
])('%s is saved as %s and the rest still go out', async (_name, expected, answer) => {
  const t = await setup()
  await t.contact('ann', { phones: ['+16785550101'] })
  await t.contact('bob', { phones: ['+16785550102'] })
  for (const channel of ['email', 'sms']) {
    provider.mockClear()
    provider.mockImplementationOnce(answer)
    const id = await t.draft({ channel })

    const res = await t.send(id)

    expect(res.status).toBe(200)
    expect(res.json.delivery).toMatchObject({ sent: 1, [expected]: 1 })
    expect(provider).toHaveBeenCalledTimes(2)
    const bad = Object.values(await t.rows(id)).find((r) => r.status === expected)
    expect(bad?.detail).toBeTruthy()
    expect((await t.send(id)).status).toBe(409)
    expect(provider).toHaveBeenCalledTimes(2)
  }
})

test('a provider that never answers is uncertain, and the request is cancelled', async () => {
  const t = await setup()
  await t.contact('ann', { phones: ['+16785550101'] })
  for (const channel of ['email', 'sms']) {
    let signal: AbortSignal | null | undefined
    provider.mockImplementationOnce((_to, s) => {
      signal = s
      return new Promise<Response>(() => {})
    })
    const id = await t.draft({ channel })

    const res = await t.send(id)

    expect(res.json.delivery).toMatchObject({ sent: 0, uncertain: 1 })
    expect((await t.rows(id)).ann?.status).toBe('uncertain')
    expect(signal?.aborted).toBe(true)
  }
})

/** A campaign that stopped partway: ann was in progress, bob was not reached. */
async function stopped(minutes: number) {
  const t = await setup()
  await t.contact('ann')
  await t.contact('bob')
  const id = await t.draft()
  await t.db.query(
    "UPDATE campaigns SET status='sending', recipient_count=2, updated_at=now() - make_interval(mins => $2) WHERE id=$1",
    [id, minutes],
  )
  await t.db.query(
    `INSERT INTO campaign_recipients (id, location_id, campaign_id, contact_id, status, address, send_key) VALUES
       ('r1',$1,$2,'ann','sending','ann@example.test','ann@example.test'),
       ('r2',$1,$2,'bob','waiting','bob@example.test','bob@example.test')`,
    [LOC, id],
  )
  const resume = (loc = LOC) => t.call('POST', `/${id}/continue`, undefined, loc)
  return { ...t, id, resume }
}

test('a stopped campaign is not restarted by Send, and Continue waits for 2 quiet minutes', async () => {
  const t = await stopped(1)
  expect((await t.call('GET', '')).json.campaigns[0]).toMatchObject({ status: 'sending', can_continue: false })
  expect((await t.send(t.id)).status).toBe(409)
  expect((await t.resume()).status).toBe(409)
  expect(provider).not.toHaveBeenCalled()
  expect((await t.rows(t.id)).ann?.status).toBe('sending')
})

test('Continue sends only to waiting recipients and never resends one in progress', async () => {
  const t = await stopped(3)
  expect((await t.call('GET', '')).json.campaigns[0]).toMatchObject({ can_continue: true })

  const results = await Promise.all([t.resume(), t.resume()])

  expect(results.map((r) => r.status).sort()).toEqual([200, 409])
  expect(sentTo()).toEqual(['bob@example.test'])
  expect(await t.rows(t.id)).toMatchObject({ ann: { status: 'uncertain' }, bob: { status: 'sent' } })
  const saved = (await t.call('GET', '')).json.campaigns[0]
  expect(saved).toMatchObject({ status: 'sent', sent_count: 1, can_continue: false })
  expect(saved.delivery).toEqual({ waiting: 0, sending: 0, sent: 1, failed: 0, uncertain: 1, skipped: 0 })
  expect((await t.resume()).status).toBe(409)
})

test('Continue works on neither a draft nor a campaign in another location', async () => {
  const t = await stopped(3)
  expect((await t.resume(OTHER)).json).toEqual({ error: 'not found' })
  expect((await t.send(t.id, OTHER)).json).toEqual({ error: 'not found' })
  expect((await t.call('POST', `/${await t.draft()}/continue`)).status).toBe(409)
  expect((await t.call('GET', '', undefined, OTHER)).json.campaigns).toEqual([])
  expect(provider).not.toHaveBeenCalled()
  expect((await t.rows(t.id)).ann?.status).toBe('sending')
})

test('with no provider, Send leaves a draft and Continue changes nothing', async () => {
  const t = await stopped(3)
  await t.db.query("UPDATE locations SET settings='{}'")
  const id = await t.draft()
  const refused = { status: 409, json: { error: 'no email provider connected' } }

  expect(await t.send(id)).toEqual(refused)
  expect(await t.status(id)).toBe('draft')
  expect(await t.rows(id)).toEqual({})

  expect(await t.resume()).toEqual(refused)
  expect((await t.rows(t.id)).ann?.status).toBe('sending')
  expect(provider).not.toHaveBeenCalled()
})

test('someone who opts out or is archived after the start, before their turn, is skipped', async () => {
  const t = await setup()
  const all = ['ann', 'bob', 'cy']
  for (const c of all) await t.contact(c)
  const id = await t.draft()
  provider.mockImplementationOnce(async (to) => {
    const [a, b] = all.filter((c) => !to.startsWith(c))
    await t.db.query("UPDATE contacts SET tags='{DND}' WHERE id=$1", [a])
    await t.db.query('UPDATE contacts SET archived_at=now() WHERE id=$1', [b])
    return accepted()
  })

  const res = await t.send(id)

  expect(provider).toHaveBeenCalledTimes(1)
  expect(res.json.delivery).toMatchObject({ sent: 1, skipped: 2 })
  const details = Object.values(await t.rows(id)).map((r) => r.detail)
  expect(details).toEqual(expect.arrayContaining(['dnd', 'archived']))
})

test('only the tagged audience is messaged, and the counts match what was saved', async () => {
  const t = await setup()
  await t.contact('ann', { tags: ['seller'] })
  await t.contact('bob', { tags: ['seller', 'unsubscribed'] })
  await t.contact('cy', { tags: ['seller'] })
  await t.contact('dee')
  provider.mockImplementation(async (to) => (to.startsWith('cy') ? new Response('{}', { status: 400 }) : accepted()))
  const id = await t.draft({ audienceTag: 'seller' })

  const res = await t.send(id)

  expect(sentTo()).toEqual(['ann@example.test', 'cy@example.test'])
  expect(Object.keys(await t.rows(id)).sort()).toEqual(['ann', 'bob', 'cy'])
  expect(res.json).toMatchObject({
    ok: true,
    campaign: { status: 'sent', recipient_count: 3, sent_count: 1 },
    delivery: { sent: 1, skipped: 1, failed: 1 },
  })
  expect(res.json.campaign.sent_at).toBeTruthy()
})

test('Continue finishes a campaign when nobody is left to message', async () => {
  const t = await stopped(3)
  await t.db.query("UPDATE campaign_recipients SET status='sent'")

  expect((await t.resume()).json.campaign).toMatchObject({ status: 'sent', sent_count: 2 })
  expect(provider).not.toHaveBeenCalled()
})

test('the sample campaign that was already sent stays sent', async () => {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await seedDatabase(db)
  const rows = await db.query(
    "SELECT status, recipient_count = sent_count AS all_sent FROM campaigns WHERE name='May cash-offer blast'",
  )
  expect(rows).toEqual([{ status: 'sent', all_sent: true }])
})
