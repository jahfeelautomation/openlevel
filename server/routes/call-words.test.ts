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
import { saveInboundSettings } from '../lib/inbound-calls'
import { setPhoneFeature } from '../lib/phone-settings'
import { customerLegTwiml } from '../lib/twilio-conference'
import { createTwilioVoiceAdapter } from '../lib/voice/twilio-voice-adapter'
import { callsRoute } from './calls'
import { callWordsRoute } from './webhooks-call-words'
import { dialerWebhookRoute } from './webhooks-voice-dialer'
import { inboundVoiceRoute } from './webhooks-voice-inbound'

// What was said on a call, written down (workflows/call-words/CONTEXT.md). Real SQL; Twilio is a stand-in.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_words'
const SID = 'AC00000000000000000000000000000000'
const TOKEN = 'test-auth-token-not-real'
const OURS = '+15550100999'
const CUSTOMER = '+15550100111'
const ORIGIN = 'https://crm.example.test'
const IN = `/api/public/voice/inbound/twilio/${LOC}`
const DIAL = `/api/public/voice/dialer/twilio/${LOC}`
const WORDS = `/api/public/voice/words/twilio/${LOC}`
const NOTICE = 'We take notes on this call.'
const REF = 'ref_abcdefghij1'

beforeEach(() => {
  vi.stubEnv('WORDCO_TWILIO_ACCOUNT_SID', SID)
  vi.stubEnv('WORDCO_TWILIO_AUTH_TOKEN', TOKEN)
})
afterEach(() => vi.unstubAllEnvs())

async function setup(opts: { on?: boolean } = {}) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id,name,slug,client_slug,settings) VALUES ($1,'Word Co','wordco','wordco',$2)", [LOC, JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: OURS } })])
  await db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ('own','o@x.test','Owner','owner','x')")
  await db.query("INSERT INTO operator_locations (operator_id,location_id) VALUES ('own',$1)", [LOC])
  await db.query("INSERT INTO phone_numbers (id,location_id,e164,operator_id) VALUES ('pn1',$1,$2,'own')", [LOC, OURS])
  await db.query("INSERT INTO contacts (id,location_id,name,phones) VALUES ('c1',$1,'Dana',ARRAY[$2])", [LOC, CUSTOMER])
  await setPhoneFeature(db, LOC, 'inbound_calls', true, 'own')
  await setPhoneFeature(db, LOC, 'dialer', true, 'own')
  await saveInboundSettings(db, LOC, { forwardTo: '+15550100222' })
  if (opts.on !== false) await saveInboundSettings(db, LOC, { record: { on: false, notice: NOTICE }, transcribe: { on: true } })
  const onCallWords = vi.fn()
  const startCustomerLeg = vi.fn(async (_: Record<string, string>) => ({ sid: 'CA_out' }))
  const app = new Hono<AppEnv>()
  app.route('/api/public/voice/words', callWordsRoute({ db, onCallWords }))
  app.route('/api/public/voice/inbound', inboundVoiceRoute({ db, onCallWords }))
  app.route('/api/public/voice/dialer', dialerWebhookRoute({ db, onCallWords, dialerClient: () => ({ startCustomerLeg }) as never }))
  return { db, app, onCallWords, startCustomerLeg }
}
type Ctx = Awaited<ReturnType<typeof setup>>

async function post(ctx: Ctx, path: string, over: Record<string, string>, signature?: string) {
  const url = `${ORIGIN}${path}`
  const params = { AccountSid: SID, CallSid: 'CA1', ...over }
  const signed = createHmac('sha1', TOKEN).update(url + Object.entries(params).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + v).join('')).digest('base64')
  const res = await ctx.app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-proto': 'https', 'x-twilio-signature': signature ?? signed },
    body: new URLSearchParams(params).toString(),
  })
  return { status: res.status, text: await res.text() }
}
const ring = (ctx: Ctx) => post(ctx, IN, { From: CUSTOMER, To: OURS })
const answered = (ctx: Ctx) => post(ctx, `${IN}/dial-done`, { From: CUSTOMER, To: OURS, DialCallStatus: 'completed', DialCallDuration: '40' })
const said = (ctx: Ctx, n: number, who: 'inbound_track' | 'outbound_track', transcript: string, over: Record<string, string> = {}) =>
  post(ctx, WORDS, { TranscriptionEvent: 'transcription-content', SequenceId: String(n), Track: who, Final: 'true', TranscriptionData: JSON.stringify({ transcript, confidence: 0.9 }), ...over })
const ended = (ctx: Ctx, over: Record<string, string> = {}) => post(ctx, WORDS, { TranscriptionEvent: 'transcription-stopped', SequenceId: '99', ...over })
const call = async (ctx: Ctx) => (await ctx.db.query<Record<string, any>>('SELECT * FROM calls'))[0]!

// ---- Turning it on ----

test('nothing is written down until the switch is on and there is a notice to say', async () => {
  const ctx = await setup({ on: false })
  expect((await ring(ctx)).text).not.toContain('<Transcription')
  await saveInboundSettings(ctx.db, LOC, { record: { on: false, notice: '' }, transcribe: { on: true } })
  expect((await ring(ctx)).text).not.toContain('<Transcription')
})

test('a caller hears the notice, then the listening starts, then the team rings, with no sound kept', async () => {
  const ctx = await setup()
  const { text } = await ring(ctx)
  const at = [`<Say>${NOTICE}</Say>`, '<Start><Transcription ', '<Dial'].map((part) => text.indexOf(part))
  expect(at.every((i) => i > 0)).toBe(true)
  expect([...at].sort((a, b) => a - b)).toEqual(at)
  expect(text).toContain(`statusCallbackUrl="${ORIGIN}${WORDS}"`)
  expect(text).toContain('track="both_tracks"')
  expect(text).not.toContain('record=')
})

test('a customer called from the app hears the notice before they join, and nothing is said with the switch off', async () => {
  for (const on of [true, false]) {
    const ctx = await setup({ on })
    await post(ctx, DIAL, { From: `client:${identityFor('own')}`, To: CUSTOMER, ref: REF })
    const { first } = ctx.startCustomerLeg.mock.calls[0]![0] as { first?: string }
    if (!on) expect(first).toBeUndefined()
    else expect(customerLegTwiml('room', first)).toMatch(new RegExp(`<Response><Say>${NOTICE}</Say><Start><Transcription .*</Start><Dial>`))
  }
})

test('a customer called by ringing our own phone hears the notice too', async () => {
  const ctx = await setup()
  const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ sid: 'CA_bridge' }), { status: 201 }))
  const provider = createTwilioVoiceAdapter({ accountSid: SID, authToken: TOKEN, from: OURS, operatorNumber: '+15550100222', fetchImpl: fetchImpl as never })
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => { c.set('operatorId', 'own'); c.set('locationId', LOC); await next() })
  app.route('/', callsRoute({ db: ctx.db, resolveVoice: async () => ({ ok: true, provider }) } as never))
  const res = await app.request(`${ORIGIN}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contactId: 'c1' }) })
  expect(res.status).toBe(200)
  const twiml = new URLSearchParams(fetchImpl.mock.calls[0]![1].body as string).get('Twiml')!
  expect(twiml).toMatch(new RegExp(`^<Response><Say>${NOTICE}</Say><Start><Transcription .*</Start><Dial>`))
})

// ---- Writing it down ----

test('an answered call ends with who said what, in order, however the pieces arrive', async () => {
  const ctx = await setup()
  await ring(ctx)
  await said(ctx, 3, 'outbound_track', 'Sure, Tuesday works.')
  await said(ctx, 2, 'inbound_track', 'Can you come Tuesday?')
  await said(ctx, 2, 'inbound_track', 'Can you come Tuesday?')
  await said(ctx, 4, 'inbound_track', 'Gre', { Final: 'false' })
  expect((await call(ctx)).transcript).toBeNull()
  await answered(ctx)
  expect(ctx.onCallWords).not.toHaveBeenCalled()
  await ended(ctx)
  const saved = await call(ctx)
  expect(saved.transcript).toBe('Customer: Can you come Tuesday?\nBusiness: Sure, Tuesday works.')
  expect(ctx.onCallWords).toHaveBeenCalledWith({ locationId: LOC, callId: saved.id })
  const [row] = await ctx.db.query<{ payload: { transcript: string } }>("SELECT payload FROM timeline_events WHERE type='call'")
  expect(row!.payload.transcript).toContain('Can you come Tuesday?')
})

test('words that finish before the call is reported over still ask for a next step, once it is', async () => {
  const ctx = await setup()
  await ring(ctx)
  await said(ctx, 2, 'inbound_track', 'Please send the quote.')
  await ended(ctx)
  expect(ctx.onCallWords).not.toHaveBeenCalled()
  await answered(ctx)
  expect(ctx.onCallWords).toHaveBeenCalledTimes(1)
})

test('a last line that arrives late is still added', async () => {
  const ctx = await setup()
  await ring(ctx)
  await said(ctx, 2, 'inbound_track', 'Please send the quote.')
  await answered(ctx)
  await ended(ctx)
  await said(ctx, 3, 'outbound_track', 'Will do.')
  expect((await call(ctx)).transcript).toBe('Customer: Please send the quote.\nBusiness: Will do.')
})

test('a call nobody answered stops listening before the greeting, and keeps only the voicemail', async () => {
  const ctx = await setup()
  await ring(ctx)
  await said(ctx, 2, 'inbound_track', 'Come on, pick up.')
  const { text } = await post(ctx, `${IN}/dial-done`, { From: CUSTOMER, To: OURS, DialCallStatus: 'no-answer' })
  expect(text.indexOf('<Stop><Transcription ')).toBeGreaterThan(0)
  expect(text.indexOf('<Stop>')).toBeLessThan(text.indexOf('<Say>'))
  await ended(ctx)
  expect((await call(ctx)).transcript).toBeNull()
  await post(ctx, `${IN}/voicemail-done`, { From: CUSTOMER, To: OURS, RecordingUrl: 'https://api.twilio.com/x/RE1', RecordingDuration: '9' })
  await said(ctx, 3, 'inbound_track', 'Late words.')
  await ended(ctx)
  expect((await call(ctx)).transcript).toBeNull()
})

test('broken, empty and unknown pieces are ignored', async () => {
  const ctx = await setup()
  await ring(ctx)
  expect((await said(ctx, 2, 'inbound_track', 'x', { TranscriptionData: 'not json' })).status).toBe(200)
  expect((await said(ctx, 3, 'inbound_track', '   ')).status).toBe(200)
  expect((await said(ctx, 4, 'inbound_track', 'x', { SequenceId: 'four' })).status).toBe(200)
  expect((await said(ctx, 5, 'inbound_track', 'x', { CallSid: 'CA_nobody' })).status).toBe(200)
  await answered(ctx)
  await ended(ctx)
  expect((await call(ctx)).transcript).toBeNull()
})

// ---- The gates ----

test('words are refused with the switch off, unsigned, or from another Twilio account', async () => {
  const off = await setup({ on: false })
  expect((await ended(off)).status).toBe(404)
  const ctx = await setup()
  await ring(ctx)
  expect((await post(ctx, WORDS, { TranscriptionEvent: 'transcription-stopped' }, 'bad')).status).toBe(401)
  expect((await ended(ctx, { AccountSid: 'AC11111111111111111111111111111111' })).status).toBe(403)
})

// ---- Calls from the app ----

test('a call from the app is reported over to the dialer itself, with no other phone set up', async () => {
  const ctx = await setup()
  await post(ctx, DIAL, { From: `client:${identityFor('own')}`, To: CUSTOMER, ref: REF })
  const { statusCallback } = ctx.startCustomerLeg.mock.calls[0]![0] as { statusCallback: string }
  await said(ctx, 2, 'inbound_track', 'Yes, go ahead.', { CallSid: 'CA_out' })
  await ended(ctx, { CallSid: 'CA_out' })
  expect((await post(ctx, statusCallback.replace(ORIGIN, ''), { CallSid: 'CA_out', CallStatus: 'completed', CallDuration: '61', Direction: 'outbound-api', From: OURS, To: CUSTOMER })).status).toBe(200)
  expect(await call(ctx)).toMatchObject({ id: REF, status: 'completed', duration_seconds: 61, direction: 'outbound', transcript: 'Customer: Yes, go ahead.' })
  expect(ctx.onCallWords).toHaveBeenCalledWith({ locationId: LOC, callId: REF })
  expect(await ctx.db.query("SELECT 1 FROM timeline_events WHERE type='call'")).toHaveLength(1)
})
