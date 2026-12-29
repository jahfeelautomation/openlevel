import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { openNow, readInboundSettings, saveInboundSettings, voicemailTwiml } from '../lib/inbound-calls'
import { phoneSettings, setPhoneFeature } from '../lib/phone-settings'
import { settingsRoute } from './settings'
import { inboundVoiceRoute } from './webhooks-voice-inbound'

// Calls to a location's own number (workflows/inbound-calls/CONTEXT.md). Real SQL; only Twilio's HTTP is a stand-in.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_in'
const SID = 'AC00000000000000000000000000000000'
const TOKEN = 'test-auth-token-not-real'
const OURS = '+15550100999'
const TEAM = '+15550100222'
const CALLER = '+15550100111'
const ORIGIN = 'https://crm.example.test'
const BASE = `/api/public/voice/inbound/twilio/${LOC}`

// Tuesday 2026-12-08 17:00 UTC = 10:00 in Phoenix (open); Sunday 2026-12-06 17:00 UTC (closed day)
const OPEN = new Date('2026-12-08T17:00:00Z')
const SUNDAY = new Date('2026-12-06T17:00:00Z')
const NIGHT = new Date('2026-12-09T09:00:00Z') // 02:00 in Phoenix

beforeEach(() => {
  vi.stubEnv('INCO_TWILIO_ACCOUNT_SID', SID)
  vi.stubEnv('INCO_TWILIO_AUTH_TOKEN', TOKEN)
})
afterEach(() => vi.unstubAllEnvs())

const HOURS = { mon: ['09:00', '17:00'], tue: ['09:00', '17:00'], wed: ['09:00', '17:00'], thu: ['09:00', '17:00'], fri: ['09:00', '17:00'], sat: null, sun: null } as const

async function setup(opts: { inbound?: boolean; texting?: boolean; now?: Date; fetchImpl?: typeof fetch } = {}) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id,name,slug,client_slug,settings) VALUES ($1,$1,'inco','inco',$2)", [
    LOC,
    JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: OURS } }),
  ])
  await db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ('own','o@x.test','Owner','owner','x'),('agt','a@x.test','Agents','agent','x')")
  if (opts.inbound !== false) await setPhoneFeature(db, LOC, 'inbound_calls', true, 'own')
  if (opts.texting) await setPhoneFeature(db, LOC, 'texting', true, 'own')
  await saveInboundSettings(db, LOC, { forwardTo: TEAM, timezone: 'America/Phoenix', hours: HOURS as never, greeting: 'Leave a message & we call back.' })
  const app = new Hono<AppEnv>()
  app.route('/api/public/voice/inbound', inboundVoiceRoute({ db, now: () => opts.now ?? OPEN, fetchImpl: opts.fetchImpl }))
  return { db, app }
}
type Ctx = Awaited<ReturnType<typeof setup>>

function sign(url: string, params: Record<string, string>, token = TOKEN) {
  return createHmac('sha1', token).update(url + Object.keys(params).sort().map((k) => k + params[k]).join('')).digest('base64')
}
async function post(ctx: Ctx, path: string, params: Record<string, string>, signature?: string | null) {
  const url = `${ORIGIN}${path}`
  const sig = signature === undefined ? sign(url, params) : signature
  const res = await ctx.app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-proto': 'https', ...(sig ? { 'x-twilio-signature': sig } : {}) },
    body: new URLSearchParams(params).toString(),
  })
  return { status: res.status, type: res.headers.get('content-type') ?? '', text: await res.text() }
}
const ring = (over: Record<string, string> = {}) => ({ AccountSid: SID, CallSid: 'CA1', From: CALLER, To: OURS, ...over })
const calls = (db: Database) => db.query<Record<string, any>>('SELECT * FROM calls')
const history = (db: Database) => db.query<Record<string, any>>("SELECT * FROM timeline_events WHERE type='call'")

// ---- Business hours ----

test('open hours are read in the business time zone: open, closed day, after close, no hours, unreadable zone', () => {
  const s = readInboundSettings({ phoneInbound: { timezone: 'America/Phoenix', hours: HOURS } })
  expect(openNow(s, OPEN)).toBe(true)
  expect(openNow(s, SUNDAY)).toBe(false)
  expect(openNow(s, NIGHT)).toBe(false)
  expect(openNow(s, new Date('2026-12-08T00:30:00Z'))).toBe(false) // 17:30 Phoenix on Monday, after close
  expect(openNow(readInboundSettings({}), NIGHT)).toBe(true) // no hours set means always open
  expect(openNow({ ...s, timezone: 'Not/AZone' }, OPEN)).toBe(false)
})

// ---- The gates: switch, signature, account ----

test('with inbound calls off every inbound webhook is a 404 and saves nothing, even signed', async () => {
  const ctx = await setup({ inbound: false })
  for (const path of ['', '/dial-done', '/voicemail-done', '/transcription', '/recording']) {
    expect((await post(ctx, BASE + path, ring())).status).toBe(404)
  }
  expect(await calls(ctx.db)).toHaveLength(0)
})

test('a bad signature is 401, another Twilio account is 403, and neither saves a call', async () => {
  const ctx = await setup()
  expect((await post(ctx, BASE, ring(), 'bad')).status).toBe(401)
  expect((await post(ctx, BASE, ring(), null)).status).toBe(401)
  expect((await post(ctx, BASE, ring({ AccountSid: 'AC11111111111111111111111111111111' }))).status).toBe(403)
  expect(await calls(ctx.db)).toHaveLength(0)
})

// ---- Ringing and voicemail ----

test('in open hours the call rings the team number and is saved as ringing, with no recording', async () => {
  const ctx = await setup()
  const r = await post(ctx, BASE, ring())
  expect(r.status).toBe(200)
  expect(r.type).toContain('text/xml')
  expect(r.text).toContain(`<Number>${TEAM}</Number>`)
  expect(r.text).toContain(`action="${ORIGIN}${BASE}/dial-done"`)
  expect(r.text).not.toContain('record=')
  expect(r.text).not.toContain('<Record')
  const [c] = await calls(ctx.db)
  expect(c).toMatchObject({ direction: 'inbound', status: 'ringing', from_number: CALLER, to_number: OURS, external_id: 'CA1' })
})

/** Two people whose app rings for this location, and one who said no. */
async function team(ctx: Ctx, dialer = true) {
  await ctx.db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ('tm-1','t@x.test','Teammate','member','x'),('tm-2','q@x.test','Quiet','member','x')")
  await ctx.db.query("INSERT INTO operator_locations (operator_id,location_id,rings_app) VALUES ('own',$1,true),('tm-1',$1,true),('tm-2',$1,false),('agt',$1,true)", [LOC])
  if (dialer) await setPhoneFeature(ctx.db, LOC, 'dialer', true, 'own')
}

test('in open hours the call also rings the app of everyone who asked for it, never the agents login', async () => {
  const ctx = await setup()
  await team(ctx)
  const { text } = await post(ctx, BASE, ring())
  expect(text.match(/<Identity>[^<]+/g)).toEqual(['<Identity>op_own', '<Identity>op_tm_1'])
  expect(text).toContain(`<Number>${TEAM}</Number>`)
})

test('a ringing app is told who is calling and which business they called', async () => {
  const ctx = await setup()
  await team(ctx)
  await ctx.db.query("INSERT INTO contacts (id,location_id,name,phones) VALUES ('c1',$1,'Dana & Co',ARRAY[$2])", [LOC, CALLER])
  const { text } = await post(ctx, BASE, ring())
  expect(text).toContain('<Parameter name="contactId" value="c1"/>')
  expect(text).toContain('<Parameter name="name" value="Dana &amp; Co"/>')
  expect(text).toContain(`<Parameter name="locationId" value="${LOC}"/>`)
})

test('a ringing app always gets words to show for the caller, even for a stranger or a hidden number', async () => {
  const ctx = await setup()
  await team(ctx)
  expect((await post(ctx, BASE, ring())).text).toContain(`<Parameter name="name" value="${CALLER}"/>`)
  expect((await post(ctx, BASE, ring({ From: 'anonymous', CallSid: 'CA' + 'e'.repeat(32) }))).text).toContain('<Parameter name="name" value="Hidden number"/>')
})

test('the app rings with no number set, and not at all after hours or with the dialer off', async () => {
  const none = await setup()
  await team(none)
  await saveInboundSettings(none.db, LOC, { forwardTo: null })
  const { text } = await post(none, BASE, ring())
  expect(text).toContain('<Identity>op_own')
  expect(text).not.toContain('<Number>')
  const night = await setup({ now: NIGHT })
  await team(night)
  expect((await post(night, BASE, ring())).text).not.toContain('<Client>')
  const off = await setup()
  await team(off, false)
  expect((await post(off, BASE, ring())).text).not.toContain('<Client>')
})

test('at most ten places ring at once, because Twilio refuses more', async () => {
  const ctx = await setup()
  await team(ctx)
  for (let i = 0; i < 12; i++) {
    await ctx.db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ($1,$2,'More','member','x')", [`more-${i}`, `m${i}@x.test`])
    await ctx.db.query('INSERT INTO operator_locations (operator_id,location_id,rings_app) VALUES ($1,$2,true)', [`more-${i}`, LOC])
  }
  const { text } = await post(ctx, BASE, ring())
  expect(text.match(/<Client>|<Number>/g)).toHaveLength(10)
  expect(text).toContain(`<Number>${TEAM}</Number>`)
})

test('after hours, on a closed day, or with no number to ring, the caller goes to voicemail with the greeting escaped', async () => {
  for (const now of [NIGHT, SUNDAY]) {
    const ctx = await setup({ now })
    const r = await post(ctx, BASE, ring())
    expect(r.text).toContain('<Record')
    expect(r.text).toContain('Leave a message &amp; we call back.')
    expect(r.text).not.toContain('<Dial')
  }
  const ctx = await setup()
  await saveInboundSettings(ctx.db, LOC, { forwardTo: null })
  expect((await post(ctx, BASE, ring())).text).toContain('<Record')
})

test('an answered call is saved completed with its length and reaches the timeline of a known caller', async () => {
  const ctx = await setup()
  await ctx.db.query("INSERT INTO contacts (id,location_id,name,phones) VALUES ('c1',$1,'Dana',ARRAY[$2])", [LOC, CALLER])
  await post(ctx, BASE, ring())
  await post(ctx, `${BASE}/dial-done`, ring({ DialCallStatus: 'completed', DialCallDuration: '75' }))
  expect((await calls(ctx.db))[0]).toMatchObject({ status: 'completed', duration_seconds: 75, contact_id: 'c1' })
  expect(await history(ctx.db)).toHaveLength(1)
})

test('a status callback arriving before or after the message was left cannot turn a voicemail into a plain call or change its length', async () => {
  const ctx = await setup()
  const { CallsRepo } = await import('../repos/calls-repo')
  const repo = new CallsRepo(ctx.db, LOC)
  const base = { provider: 'twilio', externalId: 'CA1', direction: 'inbound' as const, fromNumber: CALLER, toNumber: OURS }
  await repo.upsertExternal({ ...base, status: 'completed', durationSeconds: 60 }) // callback first
  await repo.upsertExternal({ ...base, status: 'voicemail', durationSeconds: 14 })
  await repo.upsertExternal({ ...base, status: 'completed', durationSeconds: 60 }) // and again after
  expect((await calls(ctx.db))[0]).toMatchObject({ status: 'voicemail', duration_seconds: 14 })
})

test('a follow-up that throws still hangs up and writes the history row', async () => {
  const ctx = await setup({ texting: true, fetchImpl: vi.fn(async () => { throw new Error('network down') }) as unknown as typeof fetch })
  await saveInboundSettings(ctx.db, LOC, { textBack: { on: true, message: 'Hi' } })
  await post(ctx, BASE, ring())
  const r = await post(ctx, `${BASE}/voicemail-done`, vm)
  expect(r.status).toBe(200)
  expect(r.text).toContain('<Hangup/>')
  expect(await history(ctx.db)).toHaveLength(1)
})

test('an unknown caller is a contact and their message is on the timeline even with text-back off', async () => {
  const ctx = await setup()
  await post(ctx, BASE, ring())
  const r = await post(ctx, `${BASE}/voicemail-done`, vm)
  expect([r.status, (await calls(ctx.db))[0]?.status]).toEqual([200, 'voicemail'])
  expect(await ctx.db.query('SELECT 1 FROM contacts')).toHaveLength(1)
  expect(await history(ctx.db)).toHaveLength(1)
})

test('text-back for a contact whose state is not recognised falls back to the business hours', async () => {
  const fetchImpl = twilioOk()
  const ctx = await setup({ texting: true, fetchImpl })
  await saveInboundSettings(ctx.db, LOC, TB)
  await ctx.db.query("INSERT INTO contacts (id,location_id,phones,state) VALUES ('c1',$1,ARRAY[$2],'California')", [LOC, CALLER])
  await post(ctx, BASE, ring())
  await post(ctx, `${BASE}/voicemail-done`, vm)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})

test('settings refuse an unknown time zone, hours that close before they open, and strip characters XML forbids', async () => {
  const ctx = await setup()
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => { c.set('operatorId', 'own'); c.set('locationId', LOC); await next() })
  app.route('/', settingsRoute({ db: ctx.db }))
  const put = (body: unknown) => app.request('/phone-inbound', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await put({ timezone: 'Mars/Olympus' })).status).toBe(400)
  expect((await put({ hours: { mon: ['22:00', '02:00'] } })).status).toBe(400)
  expect((await put({ hours: { mon: ['09:00', '24:00'] } })).status).toBe(200)
  const saved = await put({ greeting: 'Hi\u0000 there\u001f' })
  expect(saved.status).toBe(200)
  expect(((await saved.json()) as any).settings.greeting).toBe('Hi there')
  // and even a stored value that slipped past (older data) never reaches the TwiML
  const raw = readInboundSettings({ phoneInbound: { greeting: 'x' } })
  expect(voicemailTwiml({ ...raw, greeting: 'Hi\u0001 there' }, 'https://x.test/b')).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/)
})

test('an unanswered ring falls through to voicemail, and an answered one just hangs up', async () => {
  const ctx = await setup()
  const missed = await post(ctx, `${BASE}/dial-done`, ring({ DialCallStatus: 'no-answer' }))
  expect(missed.text).toContain('<Record')
  const answered = await post(ctx, `${BASE}/dial-done`, ring({ DialCallStatus: 'completed' }))
  expect(answered.text).toBe('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>')
})

// ---- Recording needs consent words ----

test('recording is off by default, needs both the switch and a notice, and the notice is spoken before the ring', async () => {
  const ctx = await setup()
  await saveInboundSettings(ctx.db, LOC, { record: { on: true, notice: '' } })
  expect((await post(ctx, BASE, ring())).text).not.toContain('record=')
  await saveInboundSettings(ctx.db, LOC, { record: { on: true, notice: 'Calls are recorded.' } })
  const r = await post(ctx, BASE, ring({ CallSid: 'CA2' }))
  expect(r.text).toContain('record="record-from-answer-dual"')
  expect(r.text.indexOf('<Say>Calls are recorded.</Say>')).toBeLessThan(r.text.indexOf('<Dial'))
})

test('a recording callback is kept only while recording is on, and only from Twilio hosts', async () => {
  const ctx = await setup()
  const rec = { AccountSid: SID, CallSid: 'CA1', RecordingUrl: 'https://api.twilio.com/2010-04-01/Accounts/AC0/Recordings/RE1' }
  await post(ctx, BASE, ring())
  await post(ctx, `${BASE}/recording`, rec)
  expect((await calls(ctx.db))[0]!.recording_url).toBeNull() // off
  await saveInboundSettings(ctx.db, LOC, { record: { on: true, notice: 'Calls are recorded.' } })
  await post(ctx, `${BASE}/recording`, { ...rec, RecordingUrl: 'https://evil.example.test/x' })
  expect((await calls(ctx.db))[0]!.recording_url).toBeNull()
  await post(ctx, `${BASE}/recording`, rec)
  expect((await calls(ctx.db))[0]!.recording_url).toBe(rec.RecordingUrl)
})

// ---- Voicemail, history and the transcript ----

test('a left message is saved as voicemail with its recording, linked to a known caller, and lands once on the timeline', async () => {
  const ctx = await setup()
  await ctx.db.query("INSERT INTO contacts (id,location_id,name,phones) VALUES ('c1',$1,'Dana',ARRAY[$2])", [LOC, CALLER])
  await post(ctx, BASE, ring())
  const done = { AccountSid: SID, CallSid: 'CA1', From: CALLER, To: OURS, RecordingUrl: 'https://api.twilio.com/2010-04-01/Accounts/AC0/Recordings/RE9', RecordingDuration: '14' }
  expect((await post(ctx, `${BASE}/voicemail-done`, done)).text).toContain('<Hangup/>')
  await post(ctx, `${BASE}/voicemail-done`, done)
  const [c] = await calls(ctx.db)
  expect(c).toMatchObject({ status: 'voicemail', contact_id: 'c1', duration_seconds: 14, recording_url: done.RecordingUrl })
  expect(await history(ctx.db)).toHaveLength(1)
})

test('a caller who hangs up without leaving a message is no-answer with no recording', async () => {
  const ctx = await setup()
  await post(ctx, BASE, ring())
  await post(ctx, `${BASE}/voicemail-done`, { AccountSid: SID, CallSid: 'CA1', From: CALLER, To: OURS, RecordingDuration: '0' })
  expect((await calls(ctx.db))[0]).toMatchObject({ status: 'no-answer', recording_url: null })
})

test('the transcript is saved on the call and shows in the timeline row', async () => {
  const ctx = await setup()
  await ctx.db.query("INSERT INTO contacts (id,location_id,name,phones) VALUES ('c1',$1,'Dana',ARRAY[$2])", [LOC, CALLER])
  await post(ctx, BASE, ring())
  await post(ctx, `${BASE}/voicemail-done`, { AccountSid: SID, CallSid: 'CA1', From: CALLER, To: OURS, RecordingUrl: 'https://api.twilio.com/r/1', RecordingDuration: '9' })
  await post(ctx, `${BASE}/transcription`, { AccountSid: SID, CallSid: 'CA1', TranscriptionText: 'Please call me about the quote.', TranscriptionStatus: 'completed' })
  expect((await calls(ctx.db))[0]!.transcript).toBe('Please call me about the quote.')
  const rows = await history(ctx.db)
  expect(rows).toHaveLength(1)
  expect(rows[0]!.payload.transcript).toBe('Please call me about the quote.')
})

// ---- Missed-call text-back ----

const twilioOk = () => vi.fn(async () => new Response(JSON.stringify({ sid: 'SM_tb' }), { status: 201 })) as unknown as typeof fetch & ReturnType<typeof vi.fn>
const vm = { AccountSid: SID, CallSid: 'CA1', From: CALLER, To: OURS, RecordingUrl: 'https://api.twilio.com/r/1', RecordingDuration: '9' }
const TB = { textBack: { on: true, message: 'Sorry we missed you. How can we help?' } }

test('text-back sends one text to the missed caller, makes them a contact, and a repeated delivery sends nothing more', async () => {
  const fetchImpl = twilioOk()
  const ctx = await setup({ texting: true, fetchImpl })
  await saveInboundSettings(ctx.db, LOC, TB)
  await post(ctx, BASE, ring())
  await post(ctx, `${BASE}/voicemail-done`, vm)
  await post(ctx, `${BASE}/voicemail-done`, vm)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  const form = new URLSearchParams(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body))
  expect(Object.fromEntries(form)).toMatchObject({ To: CALLER, From: OURS, Body: 'Sorry we missed you. How can we help?' })
  const contact = (await ctx.db.query<{ phones: string[]; source: string }>('SELECT * FROM contacts'))[0]!
  expect(contact).toMatchObject({ phones: [CALLER], source: 'twilio-call' })
  const [msg] = await ctx.db.query<Record<string, any>>("SELECT * FROM messages WHERE direction='outbound'")
  expect(msg).toMatchObject({ status: 'sent', provider: 'twilio', external_id: 'SM_tb', author_type: 'automation' })
  expect(await history(ctx.db)).toHaveLength(1) // the unknown caller's message is on the new contact
})

test('text-back sends nothing when text-back is off, texting is off, the caller texted STOP, or it is the middle of the night', async () => {
  const cases: [string, (c: Ctx) => Promise<void>, Date?][] = [
    ['text-back off', async () => undefined],
    ['texting off', async (c) => { await saveInboundSettings(c.db, LOC, TB); await setPhoneFeature(c.db, LOC, 'texting', false, 'own') }],
    ['STOP', async (c) => { await saveInboundSettings(c.db, LOC, TB); await c.db.query("INSERT INTO opt_outs (location_id,channel,address,source) VALUES ($1,'sms',$2,'keyword')", [LOC, CALLER]); await c.db.query("INSERT INTO contacts (id,location_id,phones) VALUES ('c1',$1,ARRAY[$2])", [LOC, CALLER]) }],
    ['night', async (c) => { await saveInboundSettings(c.db, LOC, TB) }, NIGHT],
  ]
  for (const [name, arrange, now] of cases) {
    const fetchImpl = twilioOk()
    const ctx = await setup({ texting: true, fetchImpl, now })
    await arrange(ctx)
    await post(ctx, BASE, ring())
    await post(ctx, `${BASE}/voicemail-done`, vm)
    expect(fetchImpl, name).not.toHaveBeenCalled()
  }
})

test('a Twilio refusal saves the text-back as failed and is not retried by a repeated delivery', async () => {
  const fetchImpl = vi.fn(async () => new Response('{}', { status: 400 })) as unknown as typeof fetch & ReturnType<typeof vi.fn>
  const ctx = await setup({ texting: true, fetchImpl })
  await saveInboundSettings(ctx.db, LOC, TB)
  await post(ctx, BASE, ring())
  await post(ctx, `${BASE}/voicemail-done`, vm)
  await post(ctx, `${BASE}/voicemail-done`, vm)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  expect((await ctx.db.query<{ status: string }>("SELECT status FROM messages WHERE direction='outbound'"))[0]!.status).toBe('failed')
})

// ---- Settings ----

test('how calls are answered is owner-only, validated, and saving it never turns calls on', async () => {
  const ctx = await setup({ inbound: false })
  const as = (operatorId: string) => {
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => { c.set('operatorId', operatorId); c.set('locationId', LOC); await next() })
    app.route('/', settingsRoute({ db: ctx.db }))
    return app
  }
  const put = (id: string, body: unknown) => as(id).request('/phone-inbound', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await put('agt', { greeting: 'x' })).status).toBe(403)
  expect((await put('own', { forwardTo: '555-0100' })).status).toBe(400)
  expect((await put('own', { hours: { mon: ['25:00', '17:00'] } })).status).toBe(400)
  const ok = await put('own', { forwardTo: TEAM, record: { on: true, notice: 'Recorded.' } })
  expect(ok.status).toBe(200)
  expect(((await ok.json()) as any).settings).toMatchObject({ forwardTo: TEAM, record: { on: true, notice: 'Recorded.' } })
  expect((await phoneSettings(ctx.db, LOC)).inbound_calls.on).toBe(false)
  const got = await as('own').request('/phone-inbound')
  expect(((await got.json()) as any).settings.greeting).toBeTruthy()
})
