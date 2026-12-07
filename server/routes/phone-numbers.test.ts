import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { setPhoneFeature } from '../lib/phone-settings'
import { createTwilioNumbers } from '../lib/twilio-numbers'
import { phoneNumbersRoute } from './phone-numbers'

// A location's phone numbers and port requests (workflows/phone-numbers/CONTEXT.md). Real SQL; Twilio is a stand-in.
// Nothing here can spend money or touch a real number: every Twilio call is the fake below.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_num'
const SID = 'AC00000000000000000000000000000000'
const TOKEN = 'test-auth-token-not-real'
const ORIGIN = 'https://crm.example.test'

beforeEach(() => {
  vi.stubEnv('NUMCO_TWILIO_ACCOUNT_SID', SID)
  vi.stubEnv('NUMCO_TWILIO_AUTH_TOKEN', TOKEN)
})
afterEach(() => vi.unstubAllEnvs())

function fakeTwilio() {
  return {
    listOwned: vi.fn(async () => [{ sid: 'PN1', e164: '+15550100001', friendlyName: 'Main line', voiceUrl: null, smsUrl: null }]),
    searchAvailable: vi.fn(async () => [{ e164: '+15550100002', friendlyName: '(555) 010-0002', locality: 'Phoenix', region: 'AZ', capabilities: { voice: true, sms: true, mms: true } }]),
    buy: vi.fn(async (e164: string) => ({ sid: 'PN2', e164, friendlyName: null, voiceUrl: null, smsUrl: null })),
    connectWebhooks: vi.fn(async () => undefined),
    submitPort: vi.fn(async () => ({ sid: 'KW1' })),
  }
}

async function setup(opts: { numbers?: boolean } = {}) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id,name,slug,client_slug,settings) VALUES ($1,$1,'numco','numco',$2)", [LOC, JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: '+15550100001' } })])
  await db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ('own','o@x.test','Owner','owner','x'),('agt','a@x.test','Agents','agent','x'),('tm','t@x.test','Teammate','member','x'),('out','u@x.test','Outsider','member','x')")
  await db.query("INSERT INTO operator_locations (operator_id,location_id) VALUES ('own',$1),('agt',$1),('tm',$1)", [LOC])
  if (opts.numbers !== false) await setPhoneFeature(db, LOC, 'numbers', true, 'own')
  const tw = fakeTwilio()
  const as = (operatorId: string) => {
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => { c.set('operatorId', operatorId); c.set('locationId', LOC); await next() })
    app.route('/', phoneNumbersRoute({ db, numbersClient: () => tw as never }))
    return app
  }
  const call = (op: string, method: string, path: string, body?: unknown) =>
    as(op).request(`${ORIGIN}${path}`, { method, headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { db, tw, call }
}
const json = async (r: Response) => (await r.json()) as any

// ---- Switch and roles ----

test('with the Numbers switch off, every action is refused and Twilio is never called, but the list still reads', async () => {
  const { call, tw } = await setup({ numbers: false })
  expect((await call('own', 'GET', '/')).status).toBe(200)
  for (const [m, p, b] of [['POST', '/sync'], ['GET', '/available'], ['POST', '/buy', { number: '+15550100002', confirm: 'BUY +15550100002' }], ['POST', '/ports/x/submit', { confirm: 'SUBMIT PORT', losingCarrierAccountNumber: '1' }]] as const) {
    expect((await call('own', m, p, b)).status).toBe(403)
  }
  for (const fn of Object.values(tw)) expect(fn).not.toHaveBeenCalled()
})

test('the agents login and other non-owners cannot change anything, even with the switch on', async () => {
  const { call, tw } = await setup()
  for (const op of ['agt', 'tm']) {
    for (const [m, p, b] of [['POST', '/sync'], ['GET', '/available'], ['POST', '/buy', { number: '+15550100002', confirm: 'BUY +15550100002' }], ['PATCH', '/x', { label: 'a' }], ['POST', '/ports', { numbers: ['+15550100003'], customerName: 'A', customerType: 'Business', notificationEmails: ['a@b.co'] }]] as const) {
      expect((await call(op, m, p, b)).status, `${op} ${m} ${p}`).toBe(403)
    }
  }
  for (const fn of Object.values(tw)) expect(fn).not.toHaveBeenCalled()
})

// ---- Reading and syncing ----

test('sync copies the account numbers into the list once, and shows them', async () => {
  const { call, db } = await setup()
  await call('own', 'POST', '/sync')
  const again = await json(await call('own', 'POST', '/sync'))
  expect(again.numbers).toHaveLength(1)
  expect(again.numbers[0]).toMatchObject({ e164: '+15550100001', twilio_sid: 'PN1', label: 'Main line', source: 'synced' })
  expect(await db.query('SELECT 1 FROM phone_numbers')).toHaveLength(1)
})

test('searching available numbers passes the filters and buys nothing', async () => {
  const { call, tw } = await setup()
  const r = await json(await call('own', 'GET', '/available?country=us&areaCode=480'))
  expect(r.numbers[0].e164).toBe('+15550100002')
  expect(tw.searchAvailable).toHaveBeenCalledWith({ country: 'US', areaCode: '480', contains: undefined })
  expect(tw.buy).not.toHaveBeenCalled()
  expect((await call('own', 'GET', '/available?country=USA')).status).toBe(400)
})

// ---- Buying costs money: confirmation text ----

test('buying needs the exact confirmation text, and a wrong or missing one buys nothing', async () => {
  const { call, tw } = await setup()
  for (const confirm of ['', 'buy +15550100002', 'BUY +15550100009', 'BUY']) {
    expect((await call('own', 'POST', '/buy', { number: '+15550100002', confirm })).status).toBe(400)
  }
  expect((await call('own', 'POST', '/buy', { number: 'not a number', confirm: 'BUY not a number' })).status).toBe(400)
  expect(tw.buy).not.toHaveBeenCalled()
})

test('a confirmed buy records the number once, and the same number cannot be bought twice', async () => {
  const { call, tw, db } = await setup()
  const ok = await call('own', 'POST', '/buy', { number: '+15550100002', confirm: 'BUY +15550100002' })
  expect(ok.status).toBe(201)
  expect((await db.query<{ source: string; twilio_sid: string }>('SELECT * FROM phone_numbers'))[0]).toMatchObject({ source: 'bought', twilio_sid: 'PN2' })
  expect((await call('own', 'POST', '/buy', { number: '+15550100002', confirm: 'BUY +15550100002' })).status).toBe(409)
  expect(tw.buy).toHaveBeenCalledTimes(1)
})

test('a Twilio refusal when buying records nothing', async () => {
  const { call, tw, db } = await setup()
  tw.buy.mockRejectedValueOnce(new Error('twilio send failed: 400'))
  const r = await call('own', 'POST', '/buy', { number: '+15550100002', confirm: 'BUY +15550100002' })
  expect(r.status).toBe(502)
  expect(JSON.stringify(await json(r))).not.toContain(TOKEN)
  expect(await db.query('SELECT 1 FROM phone_numbers')).toHaveLength(0)
})

// ---- Assigning and naming ----

test('a number is assigned to a person on the location team, and to nobody else', async () => {
  const { call, db } = await setup()
  await call('own', 'POST', '/sync')
  const id = (await db.query<{ id: string }>('SELECT id FROM phone_numbers'))[0]!.id
  expect((await call('own', 'PATCH', `/${id}`, { operatorId: 'out' })).status).toBe(422)
  const ok = await json(await call('own', 'PATCH', `/${id}`, { operatorId: 'tm', label: 'Dana desk' }))
  expect(ok.number).toMatchObject({ operator_id: 'tm', label: 'Dana desk' })
  const cleared = await json(await call('own', 'PATCH', `/${id}`, { operatorId: null }))
  expect(cleared.number).toMatchObject({ operator_id: null, label: 'Dana desk' })
})

// ---- Connecting webhooks changes a live number ----

test('connecting a number needs its exact confirmation, a synced number, and points at this location only', async () => {
  const { call, tw, db } = await setup()
  await call('own', 'POST', '/sync')
  const id = (await db.query<{ id: string }>('SELECT id FROM phone_numbers'))[0]!.id
  expect((await call('own', 'POST', `/${id}/connect`, { confirm: 'CONNECT' })).status).toBe(400)
  expect(tw.connectWebhooks).not.toHaveBeenCalled()
  expect((await call('own', 'POST', `/${id}/connect`, { confirm: 'CONNECT +15550100001' })).status).toBe(200)
  expect(tw.connectWebhooks).toHaveBeenCalledWith('PN1', {
    voiceUrl: `${ORIGIN}/api/public/voice/inbound/twilio/${LOC}`,
    smsUrl: `${ORIGIN}/api/public/sms/twilio/${LOC}`,
    callStatusUrl: `${ORIGIN}/api/public/voice/webhook/twilio/${LOC}`,
  })
  expect((await call('own', 'POST', '/nope/connect', { confirm: 'CONNECT +1' })).status).toBe(404)
})

// ---- Ports ----

const draft = { numbers: ['+15550100003'], customerName: 'Acme LLC', customerType: 'Business', notificationEmails: ['ops@acme.test'], note: 'Moving from Verizon' } as const

test('a port draft is saved without calling Twilio, and a submit needs the confirmation and a draft', async () => {
  const { call, tw, db } = await setup()
  const created = await json(await call('own', 'POST', '/ports', draft))
  expect(tw.submitPort).not.toHaveBeenCalled()
  const body = { losingCarrierAccountNumber: '12345', losingCarrierPin: '9999' }
  expect((await call('own', 'POST', `/ports/${created.id}/submit`, { ...body, confirm: 'submit port' })).status).toBe(400)
  expect(tw.submitPort).not.toHaveBeenCalled()
  const ok = await json(await call('own', 'POST', `/ports/${created.id}/submit`, { ...body, confirm: 'SUBMIT PORT' }))
  expect(ok).toMatchObject({ ok: true, twilioSid: 'KW1' })
  expect(tw.submitPort).toHaveBeenCalledWith(expect.objectContaining({ numbers: ['+15550100003'], losingCarrierAccountNumber: '12345', losingCarrierPin: '9999', customerName: 'Acme LLC' }))
  // never saved: the account number and PIN go to Twilio only
  const saved = JSON.stringify(await db.query('SELECT * FROM port_requests'))
  expect(saved).not.toContain('12345')
  expect(saved).not.toContain('9999')
  expect((await db.query<{ status: string }>('SELECT status FROM port_requests'))[0]!.status).toBe('submitted')
  // a second submit (double click, retry) never reaches Twilio
  expect((await call('own', 'POST', `/ports/${created.id}/submit`, { ...body, confirm: 'SUBMIT PORT' })).status).toBe(409)
  expect(tw.submitPort).toHaveBeenCalledTimes(1)
})

test('a port Twilio refuses goes back to a draft with a plain note and no secret', async () => {
  const { call, tw, db } = await setup()
  const created = await json(await call('own', 'POST', '/ports', draft))
  const { ProviderError } = await import('../lib/provider-call')
  tw.submitPort.mockRejectedValueOnce(new ProviderError('twilio', 422))
  const r = await call('own', 'POST', `/ports/${created.id}/submit`, { confirm: 'SUBMIT PORT', losingCarrierAccountNumber: '12345', losingCarrierPin: '9999' })
  expect(r.status).toBe(502)
  const [row] = await db.query<{ status: string; note: string }>('SELECT status, note FROM port_requests')
  expect(row!.status).toBe('draft')
  expect(row!.note).toContain('refused by Twilio')
  expect(JSON.stringify(row)).not.toContain('9999')
})

test('only a refusal that proves nothing started returns a port to draft; a timeout or 5xx leaves it submitted', async () => {
  const { call, tw, db } = await setup()
  const { ProviderError } = await import('../lib/provider-call')
  const created = await json(await call('own', 'POST', '/ports', draft))
  tw.submitPort.mockRejectedValueOnce(new ProviderError('twilio', 503))
  expect((await call('own', 'POST', `/ports/${created.id}/submit`, { confirm: 'SUBMIT PORT', losingCarrierAccountNumber: '1' })).status).toBe(502)
  const [row] = await db.query<{ status: string; note: string }>('SELECT status, note FROM port_requests')
  expect(row).toMatchObject({ status: 'submitted' })
  expect(row!.note).toContain('Check the Twilio console')
  // and it cannot be submitted again from there
  expect((await call('own', 'POST', `/ports/${created.id}/submit`, { confirm: 'SUBMIT PORT', losingCarrierAccountNumber: '1' })).status).toBe(409)
  expect(tw.submitPort).toHaveBeenCalledTimes(1)
})

test('a number the location already has cannot be bought again, even when it was only synced', async () => {
  const { call, db } = await setup()
  await db.query("INSERT INTO phone_numbers (id,location_id,e164,source) VALUES ('p1',$1,'+15550100002','synced')", [LOC])
  expect((await call('own', 'POST', '/buy', { number: '+15550100002', confirm: 'BUY +15550100002' })).status).toBe(409)
})

test('a submitted port is tracked by a person recording what the carrier said, and a draft cannot be tracked that way', async () => {
  const { call, db } = await setup()
  const created = await json(await call('own', 'POST', '/ports', draft))
  expect((await call('own', 'PATCH', `/ports/${created.id}`, { status: 'completed' })).status).toBe(409)
  await call('own', 'POST', `/ports/${created.id}/submit`, { confirm: 'SUBMIT PORT', losingCarrierAccountNumber: '1' })
  expect((await call('own', 'PATCH', `/ports/${created.id}`, { status: 'in_review', note: 'Carrier needs a bill copy' })).status).toBe(200)
  expect((await db.query<{ status: string; note: string }>('SELECT status, note FROM port_requests'))[0]).toMatchObject({ status: 'in_review', note: 'Carrier needs a bill copy' })
  expect((await json(await call('own', 'GET', '/ports'))).ports).toHaveLength(1)
})

// ---- The Twilio client itself ----

test('the Twilio client sends the documented requests, authenticates with the token, and never leaks it in an error', async () => {
  const seen: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), init })
    if (String(url).includes('Porting')) return new Response('{"port_in_request_sid":"KW9"}', { status: 201 })
    if (String(url).includes('/Local.json')) return new Response('{"available_phone_numbers":[{"phone_number":"+15550100005","capabilities":{"voice":true,"SMS":true,"MMS":false}}]}', { status: 200 })
    if (init.method === 'POST' && String(url).endsWith('IncomingPhoneNumbers.json')) return new Response('{"sid":"PN7","phone_number":"+15550100005"}', { status: 201 })
    if (String(url).includes('PNbad')) return new Response('{}', { status: 401 })
    return new Response('{"incoming_phone_numbers":[{"sid":"PN1","phone_number":"+15550100001","friendly_name":"x","voice_url":"","sms_url":null}]}', { status: 200 })
  }) as unknown as typeof fetch
  const tw = createTwilioNumbers({ accountSid: SID, authToken: TOKEN, fetchImpl })
  expect(await tw.listOwned()).toEqual([{ sid: 'PN1', e164: '+15550100001', friendlyName: 'x', voiceUrl: null, smsUrl: null }])
  expect((await tw.searchAvailable({ country: 'US', areaCode: '480' }))[0]).toMatchObject({ e164: '+15550100005', capabilities: { voice: true, sms: true, mms: false } })
  expect(seen[1]!.url).toContain('/AvailablePhoneNumbers/US/Local.json?')
  expect(seen[1]!.url).toContain('AreaCode=480')
  expect((await tw.buy('+15550100005')).sid).toBe('PN7')
  expect(String(seen[2]!.init.body)).toBe('PhoneNumber=%2B15550100005')
  expect((await tw.submitPort({ numbers: ['+15550100005'], customerName: 'A', customerType: 'Business', losingCarrierAccountNumber: '1', notificationEmails: ['a@b.co'] })).sid).toBe('KW9')
  expect(JSON.parse(String(seen[3]!.init.body))).toMatchObject({ account_sid: SID, phone_numbers: [{ phone_number: '+15550100005' }] })
  for (const s of seen) expect((s.init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from(`${SID}:${TOKEN}`).toString('base64')}`)
  expect(String(seen.find((x) => x.url.includes('Porting'))!.init.body)).toContain('"account_telephone_number":"+15550100005"')
  const err = await tw.connectWebhooks('PNbad', { voiceUrl: 'a', smsUrl: 'b', callStatusUrl: 'c' }).catch((e: Error) => e)
  expect(String(err)).toContain('401')
  expect(String(err)).not.toContain(TOKEN)
})
