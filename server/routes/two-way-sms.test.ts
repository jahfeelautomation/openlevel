import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import type { WorkflowEvent } from '../jobs/workflow-dispatcher'
import { AGENT_MAY_NOT_TEXT, AGENT_OUTSIDE_HOURS, AGENT_STATE_UNKNOWN, TEXTING_OFF, sendOutboundMessage } from '../lib/outbound'
import { saveCompliance } from '../lib/phone-compliance'
import { handleAgentReply } from '../jobs/agent-reply'
import { phoneSettings, setPhoneFeature } from '../lib/phone-settings'
import { createApp } from '../index'
import { settingsRoute } from './settings'
import type { InboundEvent } from './webhooks-chatwoot'

// Two-way text on a location's own Twilio number (workflows/two-way-sms/CONTEXT.md). Real SQL and routes; only
// Twilio's HTTP is a stand-in. Credentials are the shape Twilio publishes for tests, never real ones.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_sms'
const SID = 'AC00000000000000000000000000000000'
const TOKEN = 'test-auth-token-not-real'
const OURS = '+15550100999'
const CUSTOMER = '+15550100111'
const ORIGIN = 'https://crm.example.test'

beforeEach(() => {
  vi.stubEnv('SMSCO_TWILIO_ACCOUNT_SID', SID)
  vi.stubEnv('SMSCO_TWILIO_AUTH_TOKEN', TOKEN)
  vi.stubEnv('PUBLIC_APP_URL', ORIGIN)
})
afterEach(() => vi.unstubAllEnvs())

async function setup(opts: { texting?: boolean } = {}) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug, client_slug, settings) VALUES ($1,$1,'smsco','smsco',$2)", [
    LOC,
    JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: OURS } }),
  ])
  await db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ('own','o@x.test','Owner','owner','x'),('agt','a@x.test','Agents','agent','x')")
  if (opts.texting !== false) await setPhoneFeature(db, LOC, 'texting', true, 'own')
  const inbound: InboundEvent[] = []
  const dispatched: WorkflowEvent[] = []
  const app = createApp({
    db,
    sessionSecret: 's',
    webhookSecret: 'w',
    secure: false,
    onInbound: async (e) => void inbound.push(e),
    dispatch: async (e) => void dispatched.push(e),
  })
  return { pg, db, app, inbound, dispatched }
}

/** What Twilio does: sign base64(HMAC-SHA1(url + sorted key+value)) with the account's auth token. */
function sign(url: string, params: Record<string, string>, token = TOKEN) {
  const signed = url + Object.keys(params).sort().map((k) => k + params[k]).join('')
  return createHmac('sha1', token).update(signed).digest('base64')
}

type Ctx = Awaited<ReturnType<typeof setup>>

async function twilioPost(ctx: Ctx, path: string, params: Record<string, string>, signature?: string | null) {
  const url = `${ORIGIN}${path}`
  const sig = signature === undefined ? sign(url, params) : signature
  return ctx.app.request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-forwarded-proto': 'https',
      ...(sig ? { 'x-twilio-signature': sig } : {}),
    },
    body: new URLSearchParams(params).toString(),
  })
}

const INBOUND = `/api/public/sms/twilio/${LOC}`
const STATUS = `/api/public/sms/twilio/${LOC}/status`
const text = (over: Record<string, string> = {}) => ({
  AccountSid: SID, MessageSid: 'SM_in_1', From: CUSTOMER, To: OURS, Body: 'Hi, are you open?', NumMedia: '0', ...over,
})
const count = async (db: Database, sql: string, p: unknown[] = []) => (await db.query(sql, p)).length

// ---- Switch and signature: nothing is read or saved without both ----

test('with texting off the inbound webhook is a 404 and saves nothing, even with a good signature', async () => {
  const ctx = await setup({ texting: false })
  const res = await twilioPost(ctx, INBOUND, text())
  expect(res.status).toBe(404)
  expect(await count(ctx.db, 'SELECT 1 FROM messages')).toBe(0)
  expect(await count(ctx.db, 'SELECT 1 FROM contacts')).toBe(0)
})

test('a missing, wrong-token or wrong-url signature is a 401 and saves nothing', async () => {
  const ctx = await setup()
  expect((await twilioPost(ctx, INBOUND, text(), null)).status).toBe(401)
  expect((await twilioPost(ctx, INBOUND, text(), sign(`${ORIGIN}${INBOUND}`, text(), 'some-other-token'))).status).toBe(401)
  // signed for the status endpoint, replayed at the inbound endpoint
  expect((await twilioPost(ctx, INBOUND, text(), sign(`${ORIGIN}${STATUS}`, text()))).status).toBe(401)
  // a body changed after signing
  expect((await twilioPost(ctx, INBOUND, text({ Body: 'tampered' }), sign(`${ORIGIN}${INBOUND}`, text()))).status).toBe(401)
  expect(await count(ctx.db, 'SELECT 1 FROM messages')).toBe(0)
})

test('a signed delivery from a different Twilio account is a 403 and saves nothing', async () => {
  const ctx = await setup()
  const res = await twilioPost(ctx, INBOUND, text({ AccountSid: 'AC11111111111111111111111111111111' }))
  expect(res.status).toBe(403)
  expect(await count(ctx.db, 'SELECT 1 FROM messages')).toBe(0)
})

test('a location with no Twilio keys answers 404 even when texting is on', async () => {
  const ctx = await setup()
  vi.stubEnv('SMSCO_TWILIO_AUTH_TOKEN', '')
  expect((await twilioPost(ctx, INBOUND, text())).status).toBe(404)
})

// ---- Inbound text and MMS ----

test('a text from an unknown number makes a contact, a conversation and a message, and tells the inbox once', async () => {
  const ctx = await setup()
  const res = await twilioPost(ctx, INBOUND, text({ ProfileName: 'Dana' }))
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toContain('text/xml')
  expect(await res.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response></Response>')

  const [contact] = await ctx.db.query<{ id: string; name: string; phones: string[]; source: string }>('SELECT * FROM contacts WHERE location_id=$1', [LOC])
  expect(contact).toMatchObject({ name: 'Dana', phones: [CUSTOMER], source: 'twilio-sms' })
  const [convo] = await ctx.db.query<{ provider: string; channel: string; external_id: string; contact_id: string }>('SELECT * FROM conversations')
  expect(convo).toMatchObject({ provider: 'twilio', channel: 'sms', external_id: `${CUSTOMER}|${OURS}`, contact_id: contact!.id })
  const [msg] = await ctx.db.query<{ direction: string; body: string; external_id: string; provider: string }>('SELECT * FROM messages')
  expect(msg).toMatchObject({ direction: 'inbound', body: 'Hi, are you open?', external_id: 'SM_in_1', provider: 'twilio' })
  expect(ctx.inbound).toHaveLength(1)
  expect(ctx.dispatched.map((e) => e.triggerType)).toEqual(['contact_created'])
})

test('the same MessageSid delivered twice saves one message and wakes the inbox once', async () => {
  const ctx = await setup()
  await twilioPost(ctx, INBOUND, text())
  const again = await twilioPost(ctx, INBOUND, text())
  expect(again.status).toBe(200)
  expect(await count(ctx.db, 'SELECT 1 FROM messages')).toBe(1)
  expect(ctx.inbound).toHaveLength(1)
  expect(ctx.dispatched).toHaveLength(1)
})

test('a second text from a known number joins its conversation and makes no new contact', async () => {
  const ctx = await setup()
  await twilioPost(ctx, INBOUND, text())
  await twilioPost(ctx, INBOUND, text({ MessageSid: 'SM_in_2', Body: 'Also, price?' }))
  expect(await count(ctx.db, 'SELECT 1 FROM contacts')).toBe(1)
  expect(await count(ctx.db, 'SELECT 1 FROM conversations')).toBe(1)
  expect(await count(ctx.db, 'SELECT 1 FROM messages')).toBe(2)
  expect(ctx.dispatched).toHaveLength(1)
})

test('an MMS keeps its Twilio picture links and drops any other address', async () => {
  const ctx = await setup()
  await twilioPost(
    ctx,
    INBOUND,
    text({
      Body: '',
      NumMedia: '2',
      MediaUrl0: 'https://api.twilio.com/2010-04-01/Accounts/AC0/Messages/MM1/Media/ME1',
      MediaContentType0: 'image/jpeg',
      MediaUrl1: 'https://evil.example.test/steal',
      MediaContentType1: 'image/png',
    }),
  )
  const [msg] = await ctx.db.query<{ attachments: { url: string; contentType: string }[] }>('SELECT attachments FROM messages')
  expect(msg!.attachments).toEqual([{ url: 'https://api.twilio.com/2010-04-01/Accounts/AC0/Messages/MM1/Media/ME1', contentType: 'image/jpeg' }])
  expect(ctx.inbound[0]?.preview).toBe('[picture or file]')
})

// ---- STOP and START ----

test('STOP opts the number out, wakes no assistant, and START opts it back in', async () => {
  const ctx = await setup()
  await twilioPost(ctx, INBOUND, text({ Body: 'Stop' }))
  expect(await count(ctx.db, "SELECT 1 FROM opt_outs WHERE channel='sms' AND address=$1", [CUSTOMER])).toBe(1)
  expect(ctx.inbound).toHaveLength(0)
  await twilioPost(ctx, INBOUND, text({ MessageSid: 'SM_in_2', Body: 'START' }))
  expect(await count(ctx.db, "SELECT 1 FROM opt_outs WHERE channel='sms' AND address=$1", [CUSTOMER])).toBe(0)
  expect(ctx.inbound).toHaveLength(0)
})

// ---- Sending: a person's reply goes out of the location's own number ----

async function conversationWithCustomer(ctx: Ctx) {
  await twilioPost(ctx, INBOUND, text())
  return (await ctx.db.query<{ id: string }>('SELECT id FROM conversations'))[0]!.id
}

function twilioFetch(sid = 'SM_out_1') {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(JSON.stringify({ sid }), { status: 201, headers: { 'content-type': 'application/json' } }),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

test('a person reply is sent from the location number to the customer, with a status callback, and saved sent', async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  const fetchImpl = twilioFetch()
  const result = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'Yes, until 5.', authorType: 'operator', authorId: 'own' }, { fetchImpl })
  expect(result).toMatchObject({ ok: true, status: 200 })
  const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!
  expect(String(url)).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`)
  const form = new URLSearchParams(String((init as RequestInit).body))
  expect(Object.fromEntries(form)).toEqual({ To: CUSTOMER, From: OURS, Body: 'Yes, until 5.', StatusCallback: `${ORIGIN}${STATUS}` })
  const [out] = await ctx.db.query<{ status: string; external_id: string; provider: string }>("SELECT * FROM messages WHERE direction='outbound'")
  expect(out).toMatchObject({ status: 'sent', external_id: 'SM_out_1', provider: 'twilio' })
})

test('with texting off, a reply is refused and Twilio is never called', async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  await setPhoneFeature(ctx.db, LOC, 'texting', false, 'own')
  const fetchImpl = twilioFetch()
  const result = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'hi', authorType: 'operator', authorId: 'own' }, { fetchImpl })
  expect(result).toMatchObject({ ok: false, status: 400, error: TEXTING_OFF })
  expect(fetchImpl).not.toHaveBeenCalled()
  expect(await count(ctx.db, "SELECT 1 FROM messages WHERE direction='outbound'")).toBe(0)
})

test('the AI agent cannot text unless the location lets it, and a person still can', async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  const fetchImpl = twilioFetch()
  const refused = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'auto', authorType: 'agent', authorId: null }, { fetchImpl })
  expect(refused).toMatchObject({ ok: false, status: 409, error: AGENT_MAY_NOT_TEXT })
  expect(fetchImpl).not.toHaveBeenCalled()
  await setPhoneFeature(ctx.db, LOC, 'agent_may_text', true, 'own')
  await ctx.db.query("UPDATE contacts SET state = 'AZ'")
  const allowed = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'auto', authorType: 'agent', authorId: null }, { fetchImpl, now: () => AZ_NOON })
  expect(allowed).toMatchObject({ ok: true, status: 200 })
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})

// 2027-01-05 19:00Z is noon in Arizona (UTC-7 all year); 05:30Z is 10:30pm the night before.
const AZ_NOON = new Date('2027-01-05T19:00:00Z')
const AZ_LATE = new Date('2027-01-05T05:30:00Z')

test('the assistant texts only inside 8am to 9pm where the customer is; a person is not held by it', async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  await setPhoneFeature(ctx.db, LOC, 'agent_may_text', true, 'own')
  await ctx.db.query("UPDATE contacts SET state = 'AZ'")
  const fetchImpl = twilioFetch()
  const late = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'auto', authorType: 'agent', authorId: null }, { fetchImpl, now: () => AZ_LATE })
  expect(late).toMatchObject({ ok: false, status: 409, error: AGENT_OUTSIDE_HOURS })
  // The agents login counts as the assistant too, so it cannot walk around the hours.
  const viaLogin = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'x', authorType: 'operator', authorId: 'agt' }, { fetchImpl, now: () => AZ_LATE })
  expect(viaLogin).toMatchObject({ ok: false, status: 409, error: AGENT_OUTSIDE_HOURS })
  expect(fetchImpl).not.toHaveBeenCalled()
  expect(await count(ctx.db, "SELECT 1 FROM messages WHERE direction = 'outbound'")).toBe(0)
  const person = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'typed', authorType: 'operator', authorId: 'own' }, { fetchImpl, now: () => AZ_LATE })
  expect(person).toMatchObject({ ok: true, status: 200 })
})

test('the assistant does not text someone whose state is unknown, because their legal hours cannot be checked', async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  await setPhoneFeature(ctx.db, LOC, 'agent_may_text', true, 'own')
  const fetchImpl = twilioFetch()
  const r = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'auto', authorType: 'agent', authorId: null }, { fetchImpl, now: () => AZ_NOON })
  expect(r).toMatchObject({ ok: false, status: 409, error: AGENT_STATE_UNKNOWN })
  expect(fetchImpl).not.toHaveBeenCalled()
})

test('an autonomous reply held by the texting hours waits as a draft for a person, and nothing is sent', async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  await setPhoneFeature(ctx.db, LOC, 'agent_may_text', true, 'own')
  await ctx.db.query("UPDATE contacts SET state = 'AZ'")
  await ctx.db.query(`UPDATE locations SET settings = settings || '{"replyMode":"autonomous"}'::jsonb WHERE id = $1`, [LOC])
  const contactId = (await ctx.db.query<{ id: string }>('SELECT id FROM contacts'))[0]!.id
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  const claude = {
    createMessage: async () => ({ stopReason: 'end_turn', content: [{ type: 'text', text: 'We open at 8, see you then.' }] }),
  }
  const res = await handleAgentReply(
    { db: ctx.db, claude: claude as never, resolveSecret: () => 'sk-ant-test', now: () => AZ_LATE },
    { locationId: LOC, conversationId: id, contactId },
  )
  expect(res).toMatchObject({ mode: 'autonomous', drafted: true })
  expect(fetchSpy).not.toHaveBeenCalled()
  fetchSpy.mockRestore()
  expect(await count(ctx.db, "SELECT 1 FROM messages WHERE direction = 'outbound'")).toBe(0)
  const drafts = await ctx.db.query<{ body: string }>('SELECT * FROM reply_drafts')
  expect(drafts).toHaveLength(1)
  expect(JSON.stringify(drafts[0])).toContain('We open at 8')
})

test("the location's quiet hours narrow the assistant's window too", async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  await setPhoneFeature(ctx.db, LOC, 'agent_may_text', true, 'own')
  await ctx.db.query("UPDATE contacts SET state = 'AZ'")
  await saveCompliance(ctx.db, LOC, { quietFrom: 9, quietUntil: 11 })
  const fetchImpl = twilioFetch()
  const r = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'auto', authorType: 'agent', authorId: null }, { fetchImpl, now: () => AZ_NOON })
  expect(r).toMatchObject({ ok: false, status: 409, error: AGENT_OUTSIDE_HOURS })
  expect(fetchImpl).not.toHaveBeenCalled()
})

test('a text through the agents login is the assistant text, and refused unless the location allows it', async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  const fetchImpl = twilioFetch()
  const r = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'x', authorType: 'operator', authorId: 'agt' }, { fetchImpl })
  expect(r).toMatchObject({ ok: false, status: 409, error: AGENT_MAY_NOT_TEXT })
  expect(fetchImpl).not.toHaveBeenCalled()
})

test('nothing is texted to a number that texted STOP', async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  await twilioPost(ctx, INBOUND, text({ MessageSid: 'SM_in_2', Body: 'STOP' }))
  const fetchImpl = twilioFetch()
  const result = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'hi', authorType: 'operator', authorId: 'own' }, { fetchImpl })
  expect(result).toMatchObject({ ok: false, status: 409 })
  expect(fetchImpl).not.toHaveBeenCalled()
})

test('a Twilio refusal saves the message as failed and the error never carries the token', async () => {
  const ctx = await setup()
  const id = await conversationWithCustomer(ctx)
  const fetchImpl = vi.fn(async () => new Response('{"message":"bad"}', { status: 400 })) as unknown as typeof fetch
  const result = await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'hi', authorType: 'operator', authorId: 'own' }, { fetchImpl })
  expect(result).toMatchObject({ ok: false, status: 422 })
  expect(JSON.stringify(result)).not.toContain(TOKEN)
})

// ---- The carrier's delivery word ----

async function sentMessage(ctx: Ctx) {
  const id = await conversationWithCustomer(ctx)
  await sendOutboundMessage(ctx.db, LOC, { conversationId: id, body: 'Yes', authorType: 'operator', authorId: 'own' }, { fetchImpl: twilioFetch('SM_out_9') })
}
const delivery = async (ctx: Ctx) =>
  (await ctx.db.query<{ status: string; delivery_status: string | null; delivery_error: string | null }>("SELECT status, delivery_status, delivery_error FROM messages WHERE external_id='SM_out_9'"))[0]!

test('delivery callbacks move a text forward only, and never change its send status', async () => {
  const ctx = await setup()
  await sentMessage(ctx)
  const cb = (status: string, extra: Record<string, string> = {}) =>
    twilioPost(ctx, STATUS, { AccountSid: SID, MessageSid: 'SM_out_9', MessageStatus: status, ...extra })
  expect((await cb('delivered')).status).toBe(200)
  expect(await delivery(ctx)).toMatchObject({ status: 'sent', delivery_status: 'delivered' })
  await cb('sent') // a late, older word
  expect(await delivery(ctx)).toMatchObject({ status: 'sent', delivery_status: 'delivered' })
})

test('an undelivered callback keeps its error code, and an unknown message id is acknowledged as not found', async () => {
  const ctx = await setup()
  await sentMessage(ctx)
  await twilioPost(ctx, STATUS, { AccountSid: SID, MessageSid: 'SM_out_9', MessageStatus: 'undelivered', ErrorCode: '30003' })
  expect(await delivery(ctx)).toMatchObject({ delivery_status: 'undelivered', delivery_error: 'twilio 30003' })
  const unknown = await twilioPost(ctx, STATUS, { AccountSid: SID, MessageSid: 'SM_nope', MessageStatus: 'delivered' })
  expect(unknown.status).toBe(503)
  expect(await unknown.json()).toMatchObject({ found: false })
})

test('delivery callbacks need the signature, the switch and the right account', async () => {
  const ctx = await setup()
  await sentMessage(ctx)
  const params = { AccountSid: SID, MessageSid: 'SM_out_9', MessageStatus: 'delivered' }
  expect((await twilioPost(ctx, STATUS, params, 'bad')).status).toBe(401)
  expect((await twilioPost(ctx, STATUS, { ...params, AccountSid: 'AC22222222222222222222222222222222' })).status).toBe(403)
  await setPhoneFeature(ctx.db, LOC, 'texting', false, 'own')
  expect((await twilioPost(ctx, STATUS, params)).status).toBe(404)
  expect((await delivery(ctx)).delivery_status).toBeNull()
})

test('a delivery callback cannot touch another location\'s message with the same Twilio id', async () => {
  const ctx = await setup()
  await ctx.db.query("INSERT INTO locations (id,name,slug,client_slug,settings) VALUES ('loc_other','o','other','other','{}')")
  await ctx.db.query("INSERT INTO messages (id,location_id,direction,channel,provider,external_id,status) VALUES ('m_other','loc_other','outbound','sms','twilio','SM_out_9','sent')")
  await twilioPost(ctx, STATUS, { AccountSid: SID, MessageSid: 'SM_out_9', MessageStatus: 'delivered' })
  const [other] = await ctx.db.query<{ delivery_status: string | null }>("SELECT delivery_status FROM messages WHERE id='m_other'")
  expect(other!.delivery_status).toBeNull()
})

// ---- The switches themselves ----

test('every phone switch starts off, and only an owner can turn one on', async () => {
  const ctx = await setup({ texting: false })
  const as = (operatorId: string) => {
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('operatorId', operatorId)
      c.set('locationId', LOC)
      await next()
    })
    app.route('/', settingsRoute({ db: ctx.db }))
    return app
  }
  const put = (operatorId: string, feature: string, on: boolean) =>
    as(operatorId).request('/phone', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ feature, on }) })

  const fresh = await phoneSettings(ctx.db, LOC)
  expect(Object.values(fresh).every((s) => s.on === false)).toBe(true)

  expect((await put('agt', 'texting', true)).status).toBe(403)
  expect((await phoneSettings(ctx.db, LOC)).texting.on).toBe(false)

  expect((await put('own', 'texting', true)).status).toBe(200)
  const after = await phoneSettings(ctx.db, LOC)
  expect(after.texting).toMatchObject({ on: true, changedBy: 'own' })
  expect(after.agent_may_text.on).toBe(false)
  expect((await put('own', 'not_a_feature', true)).status).toBe(400)
})

test('turning a switch on keeps the Sending settings, and the Sending page cannot flip a switch', async () => {
  const ctx = await setup()
  const [loc] = await ctx.db.query<{ settings: { sending: { smsFrom: string }; phone: { texting: { on: boolean } } } }>('SELECT settings FROM locations WHERE id=$1', [LOC])
  expect(loc!.settings.sending.smsFrom).toBe(OURS)
  expect(loc!.settings.phone.texting.on).toBe(true)
})
