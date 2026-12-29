import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { identityFor } from '../lib/dialer'
import { ProviderError } from '../lib/provider-call'
import { setPhoneFeature } from '../lib/phone-settings'
import { createDialerClient } from '../lib/twilio-conference'
import { dialerRoute } from './dialer'
import { dialerWebhookRoute } from './webhooks-voice-dialer'

// The browser and mobile dialer (workflows/dialer/CONTEXT.md). Real SQL; Twilio is a stand-in, so no call is ever placed.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_dial'
const SID = 'AC00000000000000000000000000000000'
const TOKEN = 'test-auth-token-not-real'
const KEY_SID = 'SK00000000000000000000000000000000'
const KEY_SECRET = 'test-api-key-secret-not-real'
const APP_SID = 'AP00000000000000000000000000000000'
const OURS = '+15550100999'
const MINE = '+15550100888'
const CUSTOMER = '+15550100111'
const ORIGIN = 'https://crm.example.test'
const HOOK = `/api/public/voice/dialer/twilio/${LOC}`
const REF = 'ref_abcdefghij1'

beforeEach(() => {
  vi.stubEnv('DIALCO_TWILIO_ACCOUNT_SID', SID)
  vi.stubEnv('DIALCO_TWILIO_AUTH_TOKEN', TOKEN)
  vi.stubEnv('DIALCO_TWILIO_API_KEY_SID', KEY_SID)
  vi.stubEnv('DIALCO_TWILIO_API_KEY_SECRET', KEY_SECRET)
  vi.stubEnv('DIALCO_TWILIO_TWIML_APP_SID', APP_SID)
})
afterEach(() => vi.unstubAllEnvs())

function fakeClient() {
  return {
    startCustomerLeg: vi.fn(async () => ({ sid: 'CA_customer' })),
    hold: vi.fn(async () => undefined),
    transfer: vi.fn(async () => ({ sid: 'CA_third' })),
    callStatus: vi.fn(async () => 'ringing'),
  }
}

async function setup(opts: { dialer?: boolean } = {}) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id,name,slug,client_slug,settings) VALUES ($1,'Dial Co','dialco','dialco',$2)", [LOC, JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: OURS } })])
  await db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ('own','o@x.test','Owner','owner','x'),('tm-1','t@x.test','Teammate','member','x'),('agt','a@x.test','Agents','agent','x'),('out','u@x.test','Outsider','member','x')")
  await db.query("INSERT INTO operator_locations (operator_id,location_id) VALUES ('own',$1),('tm-1',$1),('agt',$1)", [LOC])
  await db.query("INSERT INTO phone_numbers (id,location_id,e164,operator_id) VALUES ('pn1',$1,$2,'tm-1')", [LOC, MINE])
  await db.query("INSERT INTO contacts (id,location_id,name,phones) VALUES ('c1',$1,'Dana',ARRAY[$2])", [LOC, CUSTOMER])
  if (opts.dialer !== false) await setPhoneFeature(db, LOC, 'dialer', true, 'own')
  const tw = fakeClient()
  const now = () => new Date('2026-12-08T17:00:00Z')
  const as = (operatorId: string) => {
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => { c.set('operatorId', operatorId); c.set('locationId', LOC); await next() })
    app.route('/', dialerRoute({ db, now, dialerClient: () => tw as never }))
    return app
  }
  const hook = new Hono<AppEnv>()
  hook.route('/api/public/voice/dialer', dialerWebhookRoute({ db, dialerClient: () => tw as never }))
  return { db, tw, as, hook }
}
type Ctx = Awaited<ReturnType<typeof setup>>
const json = async (r: Response) => (await r.json()) as any

// ---- Token ----

test('the token is refused with the dialer off, for an outsider, and for the agents login unless the location allows it', async () => {
  const off = await setup({ dialer: false })
  expect((await off.as('tm-1').request('/token', { method: 'POST' })).status).toBe(403)
  const ctx = await setup()
  expect((await ctx.as('out').request('/token', { method: 'POST' })).status).toBe(403)
  expect((await ctx.as('agt').request('/token', { method: 'POST' })).status).toBe(403)
  await setPhoneFeature(ctx.db, LOC, 'agent_may_call', true, 'own')
  expect((await ctx.as('agt').request('/token', { method: 'POST' })).status).toBe(200)
})

test('the token names this person, may place calls only through the location\'s own app, and is signed with its key', async () => {
  const ctx = await setup()
  const r = await json(await ctx.as('tm-1').request('/token', { method: 'POST' }))
  const [h, p, sig] = r.token.split('.')
  expect(createHmac('sha256', KEY_SECRET).update(`${h}.${p}`).digest('base64url')).toBe(sig)
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString())
  expect(claims).toMatchObject({ iss: KEY_SID, sub: SID, grants: { identity: 'op_tm_1', voice: { outgoing: { application_sid: APP_SID } } } })
  expect(claims.exp - claims.iat).toBe(3600)
  expect(r).toMatchObject({ identity: 'op_tm_1', callerId: MINE })
  expect(JSON.stringify(r)).not.toContain(KEY_SECRET)
  expect(JSON.stringify(r)).not.toContain(TOKEN)
})

test('the caller id is the location number when the person has none, and missing dialer keys say so', async () => {
  const ctx = await setup()
  expect((await json(await ctx.as('own').request('/token', { method: 'POST' }))).callerId).toBe(OURS)
  vi.stubEnv('DIALCO_TWILIO_TWIML_APP_SID', '')
  const r = await ctx.as('own').request('/token', { method: 'POST' })
  expect(r.status).toBe(409)
  expect((await json(r)).error).toContain('dialer keys')
})

// ---- Calls that ring in the app ----

const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString())
const send = (ctx: Ctx, who: string, method: string, path: string, body: unknown) =>
  ctx.as(who).request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const PUSH_SID = 'CR00000000000000000000000000000000'

test('a phone gets a token that can ring only with Answer calls on and that kind of phone set up', async () => {
  const ctx = await setup()
  const voice = async (body: unknown) => claimsOf((await json(await send(ctx, 'tm-1', 'POST', '/token', body))).token).grants.voice
  vi.stubEnv('DIALCO_TWILIO_PUSH_CREDENTIAL_ANDROID', PUSH_SID)
  expect(await voice({ platform: 'android' })).toEqual({ outgoing: { application_sid: APP_SID } })
  await setPhoneFeature(ctx.db, LOC, 'inbound_calls', true, 'own')
  expect(await voice({ platform: 'android' })).toEqual({ outgoing: { application_sid: APP_SID }, incoming: { allow: true }, push_credential_sid: PUSH_SID })
  expect(await voice({ platform: 'ios' })).toEqual({ outgoing: { application_sid: APP_SID } })
  expect(await voice({})).toEqual({ outgoing: { application_sid: APP_SID } })
})

test('each person chooses whether calls ring their app, for themselves only', async () => {
  const ctx = await setup()
  const ringing = async (who: string) => json(await ctx.as(who).request('/ringing'))
  expect(await ringing('tm-1')).toEqual({ on: false })
  expect((await send(ctx, 'tm-1', 'PUT', '/ringing', { on: true })).status).toBe(200)
  expect(await ringing('tm-1')).toEqual({ on: true })
  expect(await ringing('own')).toEqual({ on: false })
  await send(ctx, 'tm-1', 'PUT', '/ringing', { on: false })
  expect(await ringing('tm-1')).toEqual({ on: false })
})

test('an outsider and the agents login can never have calls ring them, but anyone may turn it off with the dialer off', async () => {
  const ctx = await setup()
  await setPhoneFeature(ctx.db, LOC, 'agent_may_call', true, 'own')
  expect((await send(ctx, 'out', 'PUT', '/ringing', { on: true })).status).toBe(403)
  expect((await send(ctx, 'agt', 'PUT', '/ringing', { on: true })).status).toBe(403)
  await send(ctx, 'tm-1', 'PUT', '/ringing', { on: true })
  await setPhoneFeature(ctx.db, LOC, 'dialer', false, 'own')
  expect((await send(ctx, 'own', 'PUT', '/ringing', { on: true })).status).toBe(403)
  expect((await send(ctx, 'tm-1', 'PUT', '/ringing', { on: false })).status).toBe(200)
})

// ---- The voice URL Twilio calls when someone dials ----

const sign = (url: string, p: Record<string, string>) => createHmac('sha1', TOKEN).update(url + Object.keys(p).sort().map((k) => k + p[k]).join('')).digest('base64')
async function dial(ctx: Ctx, over: Record<string, string> = {}, signature?: string) {
  const params = { AccountSid: SID, CallSid: 'CA_parent', From: `client:${identityFor('tm-1')}`, To: CUSTOMER, ref: REF, ...over }
  const url = `${ORIGIN}${HOOK}`
  const res = await ctx.hook.request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-proto': 'https', 'x-twilio-signature': signature ?? sign(url, params) }, body: new URLSearchParams(params).toString() })
  return { status: res.status, text: await res.text() }
}
const calls = (db: Database) => db.query<Record<string, any>>('SELECT * FROM calls')

test('with the dialer off the voice URL is a 404, and a bad signature is a 401, and nothing is saved or rung', async () => {
  const off = await setup({ dialer: false })
  expect((await dial(off)).status).toBe(404)
  const ctx = await setup()
  expect((await dial(ctx, {}, 'bad')).status).toBe(401)
  expect(await calls(ctx.db)).toHaveLength(0)
  expect(ctx.tw.startCustomerLeg).not.toHaveBeenCalled()
})

test('a dial from anyone but a team member allowed to call, or to a bad number, or with a bad reference, rings nobody', async () => {
  const ctx = await setup()
  const cases: Record<string, string>[] = [
    { From: 'client:op_out' }, // not on the team
    { From: 'client:someone_else' },
    { From: `client:${identityFor('agt')}` }, // the agents login, not allowed
    { To: '5551234' },
    { To: 'sip:evil@example.test' },
    { ref: 'short' },
  ]
  for (const c of cases) {
    const r = await dial(ctx, c)
    expect(r.text, JSON.stringify(c)).toContain('<Hangup/>')
  }
  expect(await calls(ctx.db)).toHaveLength(0)
  expect(ctx.tw.startCustomerLeg).not.toHaveBeenCalled()
})

test('a dial rings the customer from the person\'s number into a room, saves the call under the browser\'s reference, and joins the person to the room', async () => {
  const ctx = await setup()
  const r = await dial(ctx)
  expect(r.text).toContain(`<Conference startConferenceOnEnter="true" endConferenceOnExit="true" beep="false">ol-${LOC}-${REF}</Conference>`)
  expect(ctx.tw.startCustomerLeg).toHaveBeenCalledWith({ to: CUSTOMER, from: MINE, room: `ol-${LOC}-${REF}`, statusCallback: `${ORIGIN}/api/public/voice/webhook/twilio/${LOC}` })
  expect((await calls(ctx.db))[0]).toMatchObject({ id: REF, direction: 'outbound', from_number: MINE, to_number: CUSTOMER, contact_id: 'c1', placed_by: 'tm-1', external_id: 'CA_customer', status: 'ringing' })
})

test('the same reference twice rings the customer once', async () => {
  const ctx = await setup()
  await dial(ctx)
  const again = await dial(ctx)
  expect(again.text).toContain(`ol-${LOC}-${REF}`)
  expect(ctx.tw.startCustomerLeg).toHaveBeenCalledTimes(1)
  expect(await calls(ctx.db)).toHaveLength(1)
})

test('a repeated reference does not rejoin a failed, unstarted or foreign call', async () => {
  const ctx = await setup()
  await dial(ctx)
  await ctx.db.query("UPDATE calls SET external_id=NULL")
  const unstarted = await dial(ctx)
  expect(unstarted.text).toContain('<Say>That call could not be placed.</Say>')
  await ctx.db.query("UPDATE calls SET external_id='CA1', placed_by=NULL")
  const foreign = await dial(ctx)
  expect(foreign.text).toContain('<Say>That call could not be placed.</Say>')
  await ctx.db.query("UPDATE calls SET placed_by='tm-1', status='failed'")
  expect((await dial(ctx)).text).toContain('<Say>That call could not be placed.</Say>')
})

test('when Twilio will not ring the customer the call is saved as failed and the person hears so', async () => {
  const ctx = await setup()
  ctx.tw.startCustomerLeg.mockRejectedValueOnce(new ProviderError('twilio', 400))
  const r = await dial(ctx)
  expect(r.text).toContain('<Say>That call could not be placed.</Say>')
  expect((await calls(ctx.db))[0]).toMatchObject({ status: 'failed', placed_by: 'tm-1' })
})

// ---- Hold and transfer ----

async function placed(ctx: Ctx) {
  await dial(ctx)
}
const post = (ctx: Ctx, op: string, path: string, body: unknown) => ctx.as(op).request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('the person who placed a call can hold and resume the customer, in that call\'s room', async () => {
  const ctx = await setup()
  await placed(ctx)
  expect((await post(ctx, 'tm-1', `/calls/${REF}/hold`, { on: true })).status).toBe(200)
  expect(ctx.tw.hold).toHaveBeenLastCalledWith(`ol-${LOC}-${REF}`, 'CA_customer', true)
  await post(ctx, 'tm-1', `/calls/${REF}/hold`, { on: false })
  expect(ctx.tw.hold).toHaveBeenLastCalledWith(`ol-${LOC}-${REF}`, 'CA_customer', false)
})

test('nobody else can hold or transfer it, not even an owner, and a made-up or ended call is refused', async () => {
  const ctx = await setup()
  await placed(ctx)
  expect((await post(ctx, 'own', `/calls/${REF}/hold`, { on: true })).status).toBe(404)
  expect((await post(ctx, 'tm-1', '/calls/ref_doesnotexist1/hold', { on: true })).status).toBe(404)
  expect((await post(ctx, 'tm-1', '/calls/bad/hold', { on: true })).status).toBe(404)
  await ctx.db.query("UPDATE calls SET status='completed' WHERE id=$1", [REF])
  expect((await post(ctx, 'tm-1', `/calls/${REF}/hold`, { on: true })).status).toBe(409)
  expect(ctx.tw.hold).not.toHaveBeenCalled()
})

test('a transfer brings in a valid number from the same caller id, and a bad number or a switch-off refuses', async () => {
  const ctx = await setup()
  await placed(ctx)
  expect((await post(ctx, 'tm-1', `/calls/${REF}/transfer`, { to: 'not a number' })).status).toBe(400)
  expect((await post(ctx, 'tm-1', `/calls/${REF}/transfer`, { to: '+15550100777' })).status).toBe(200)
  expect(ctx.tw.transfer).toHaveBeenCalledWith(`ol-${LOC}-${REF}`, 'CA_customer', '+15550100777', MINE)
  await setPhoneFeature(ctx.db, LOC, 'dialer', false, 'own')
  expect((await post(ctx, 'tm-1', `/calls/${REF}/transfer`, { to: '+15550100777' })).status).toBe(403)
  expect(ctx.tw.transfer).toHaveBeenCalledTimes(1)
})

test('the person who placed a call can see when the customer answers, and nobody else can', async () => {
  const ctx = await setup()
  await placed(ctx)
  const look = async (op: string) => { const r = await ctx.as(op).request(`/calls/${REF}`); return { status: r.status, body: await json(r) } }
  expect(await look('tm-1')).toEqual({ status: 200, body: { status: 'ringing', answered: false } })
  ctx.tw.callStatus.mockResolvedValueOnce('in-progress')
  expect((await look('tm-1')).body).toEqual({ status: 'in-progress', answered: true })
  expect(ctx.tw.callStatus).toHaveBeenLastCalledWith('CA_customer')
  expect((await look('own')).status).toBe(404)
  ctx.tw.callStatus.mockRejectedValueOnce(new ProviderError('twilio', 500))
  expect((await look('tm-1')).status).toBe(502)
})

test('a Twilio failure on hold says so plainly, with no secret', async () => {
  const ctx = await setup()
  await placed(ctx)
  ctx.tw.hold.mockRejectedValueOnce(new ProviderError('twilio', 404))
  const r = await post(ctx, 'tm-1', `/calls/${REF}/hold`, { on: true })
  expect(r.status).toBe(502)
  expect(JSON.stringify(await json(r))).not.toContain(TOKEN)
})

// ---- The Twilio client ----

test('the conference client sends the documented requests and never leaks the token', async () => {
  const seen: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), init })
    if (String(url).endsWith('/Calls/CA9.json')) return new Response('{"sid":"CA9","status":"in-progress"}', { status: 200 })
    if (String(url).endsWith('/Calls.json')) return new Response('{"sid":"CA9"}', { status: 201 })
    if (String(url).includes('Conferences.json?')) return new Response('{"conferences":[{"sid":"CF1"}]}', { status: 200 })
    if (String(url).endsWith('/Participants.json') && init.method === 'GET') return new Response('{"participants":[{"call_sid":"CA_customer"},{"call_sid":"CA_agent"}]}', { status: 200 })
    if (String(url).endsWith('/Participants.json')) return new Response('{"call_sid":"CA_third"}', { status: 201 })
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch
  const dc = createDialerClient({ accountSid: SID, authToken: TOKEN, fetchImpl })
  expect((await dc.startCustomerLeg({ to: CUSTOMER, from: MINE, room: 'ol-x', statusCallback: 'https://s.test/cb' })).sid).toBe('CA9')
  const body = new URLSearchParams(String(seen[0]!.init.body))
  expect(body.get('Twiml')).toContain('<Conference startConferenceOnEnter="true" endConferenceOnExit="true" beep="false">ol-x</Conference>')
  expect(body.get('StatusCallback')).toBe('https://s.test/cb')
  expect(await dc.callStatus('CA9')).toBe('in-progress')
  await dc.hold('ol-x', 'CA_customer', true)
  const holdCall = seen.find((s) => s.url.endsWith('/Participants/CA_customer.json'))!
  expect(String(holdCall.init.body)).toBe('Hold=true')
  expect((await dc.transfer('ol-x', 'CA_customer', '+15550100777', MINE)).sid).toBe('CA_third')
  const agentOff = seen.find((s) => s.url.endsWith('/Participants/CA_agent.json'))!
  expect(String(agentOff.init.body)).toBe('EndConferenceOnExit=false')
  for (const s of seen) expect((s.init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from(`${SID}:${TOKEN}`).toString('base64')}`)
  const bad = createDialerClient({ accountSid: SID, authToken: TOKEN, fetchImpl: (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch })
  const err = await bad.hold('ol-x', 'CA', true).catch((e: Error) => e)
  expect(String(err)).not.toContain(TOKEN)
})
