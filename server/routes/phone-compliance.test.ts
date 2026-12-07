import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { CallsRepo } from '../repos/calls-repo'
import { saveInboundSettings } from '../lib/inbound-calls'
import { missedCallTextback } from '../lib/missed-call-textback'
import { isHelpKeyword, readCompliance, saveCompliance } from '../lib/phone-compliance'
import { setPhoneFeature } from '../lib/phone-settings'
import { textingWindow } from '../lib/sending/automation-send'
import { createTwilioA2p } from '../lib/twilio-a2p'
import { settingsRoute } from './settings'

// Texting rules (workflows/phone-compliance/CONTEXT.md). Real SQL and routes; Twilio is a stand-in.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_cmp'
const SID = 'AC00000000000000000000000000000000'
const TOKEN = 'test-auth-token-not-real'
const OURS = '+15550100999'
const CALLER = '+15550100111'
const ORIGIN = 'https://crm.example.test'
const SMS = `/api/public/sms/twilio/${LOC}`

beforeEach(() => {
  vi.stubEnv('CMPCO_TWILIO_ACCOUNT_SID', SID)
  vi.stubEnv('CMPCO_TWILIO_AUTH_TOKEN', TOKEN)
})
afterEach(() => vi.unstubAllEnvs())

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id,name,slug,client_slug,settings) VALUES ($1,'Acme Plumbing','cmpco','cmpco',$2)", [LOC, JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: OURS } })])
  await db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ('own','o@x.test','Owner','owner','x'),('agt','a@x.test','Agents','agent','x')")
  await setPhoneFeature(db, LOC, 'texting', true, 'own')
  const inbound: unknown[] = []
  const app = createApp({ db, sessionSecret: 's', webhookSecret: 'w', secure: false, onInbound: async (e) => void inbound.push(e) })
  return { db, app, inbound }
}
type Ctx = Awaited<ReturnType<typeof setup>>
const sign = (url: string, p: Record<string, string>) => createHmac('sha1', TOKEN).update(url + Object.keys(p).sort().map((k) => k + p[k]).join('')).digest('base64')
async function text(ctx: Ctx, body: string, sid = 'SM1') {
  const params = { AccountSid: SID, MessageSid: sid, From: CALLER, To: OURS, Body: body, NumMedia: '0' }
  const url = `${ORIGIN}${SMS}`
  const res = await ctx.app.request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-proto': 'https', 'x-twilio-signature': sign(url, params) }, body: new URLSearchParams(params).toString() })
  return { status: res.status, text: await res.text() }
}
const outbound = (db: Database) => db.query<Record<string, any>>("SELECT * FROM messages WHERE direction='outbound'")

// ---- HELP ----

test('HELP and INFO are keywords only on their own', () => {
  for (const w of ['HELP', 'help', ' Info! ', 'INFO.']) expect(isHelpKeyword(w), w).toBe(true)
  for (const w of ['help me please', 'I need help', 'helpful', '', null]) expect(isHelpKeyword(w as string), String(w)).toBe(false)
})

test('HELP gets the default reply in the answer to Twilio, names the business and STOP, and is saved without waking the assistant', async () => {
  const ctx = await setup()
  const r = await text(ctx, 'help')
  expect(r.status).toBe(200)
  expect(r.text).toContain('<Message>Acme Plumbing: reply here to reach us. Reply STOP to opt out. Msg &amp; data rates may apply.</Message>')
  expect(ctx.inbound).toHaveLength(0)
  expect((await outbound(ctx.db))[0]).toMatchObject({ author_type: 'system', status: 'sent', provider: 'twilio' })
  expect(await ctx.db.query("SELECT 1 FROM opt_outs")).toHaveLength(0)
})

test('a number that texted STOP gets no HELP reply and no saved reply', async () => {
  const ctx = await setup()
  await text(ctx, 'STOP', 'SM1')
  const r = await text(ctx, 'HELP', 'SM2')
  expect(r.text).not.toContain('<Message>')
  expect(await outbound(ctx.db)).toHaveLength(0)
})

test('the owner\'s own HELP words are used and escaped, and an ordinary message gets no automatic reply', async () => {
  const ctx = await setup()
  await saveCompliance(ctx.db, LOC, { helpMessage: 'Call 555-0100 <anytime>. Reply STOP to end.' })
  expect((await text(ctx, 'HELP')).text).toContain('<Message>Call 555-0100 &lt;anytime&gt;. Reply STOP to end.</Message>')
  const normal = await text(ctx, 'what are your hours?', 'SM2')
  expect(normal.text).not.toContain('<Message>')
  expect(ctx.inbound).toHaveLength(1)
})

test('STOP still opts out and gets no reply from us, and a repeated HELP delivery answers once', async () => {
  const ctx = await setup()
  const stop = await text(ctx, 'STOP')
  expect(stop.text).not.toContain('<Message>')
  expect(await ctx.db.query("SELECT 1 FROM opt_outs")).toHaveLength(1)
  const other = await setup()
  await text(other, 'HELP', 'SM9')
  await text(other, 'HELP', 'SM9')
  expect(await outbound(other.db)).toHaveLength(1)
})

// ---- Quiet hours ----

test('quiet hours can only be narrowed inside 8am to 9pm, never widened', async () => {
  expect(readCompliance({}).hours).toEqual({ from: 8, until: 21 })
  expect(readCompliance({ phoneCompliance: { quietFrom: 9, quietUntil: 18 } }).hours).toEqual({ from: 9, until: 18 })
  // stored values outside the federal window, or backwards, are ignored
  expect(readCompliance({ phoneCompliance: { quietFrom: 5, quietUntil: 23 } }).hours).toEqual({ from: 8, until: 21 })
  expect(readCompliance({ phoneCompliance: { quietFrom: 15, quietUntil: 12 } }).hours).toEqual({ from: 8, until: 21 })
})

test('the texting window follows the location\'s own hours', () => {
  const at = new Date('2026-12-09T03:00:00Z') // 20:00 in Phoenix
  expect(textingWindow('AZ', at).ok).toBe(true)
  const narrow = textingWindow('AZ', at, { from: 9, until: 18 })
  expect(narrow.ok).toBe(false)
  expect('nextAt' in narrow && narrow.nextAt > at).toBe(true)
})

test('missed-call text-back respects the location\'s quiet hours', async () => {
  for (const [quiet, expected] of [[{ quietFrom: 9, quietUntil: 18 }, 0], [{}, 1]] as const) {
    const ctx = await setup()
    await saveInboundSettings(ctx.db, LOC, { timezone: 'America/Phoenix', textBack: { on: true, message: 'Sorry we missed you' } })
    await saveCompliance(ctx.db, LOC, quiet)
    const { call } = await new CallsRepo(ctx.db, LOC).upsertExternal({ provider: 'twilio', externalId: 'CA1', direction: 'inbound', status: 'voicemail', fromNumber: CALLER, toNumber: OURS })
    const fetchImpl = vi.fn(async () => new Response('{"sid":"SM_tb"}', { status: 201 })) as unknown as typeof fetch
    await missedCallTextback(ctx.db, LOC, call, { fetchImpl, now: new Date('2026-12-09T03:00:00Z') }) // 20:00 in Phoenix
    expect(fetchImpl).toHaveBeenCalledTimes(expected)
  }
})

// ---- Settings ----

function as(ctx: Ctx, operatorId: string, a2p?: any) {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => { c.set('operatorId', operatorId); c.set('locationId', LOC); await next() })
  app.route('/', settingsRoute({ db: ctx.db, a2pClient: a2p }))
  return app
}
const put = (ctx: Ctx, op: string, body: unknown) => as(ctx, op).request('/phone-compliance', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('changing one end of the hours is checked against the other, so it cannot quietly reset the owner\'s choice', async () => {
  const ctx = await setup()
  await put(ctx, 'own', { quietFrom: 9, quietUntil: 12, helpMessage: 'Call us' })
  expect((await put(ctx, 'own', { quietFrom: 20 })).status).toBe(400)
  const got = (await (await as(ctx, 'own').request('/phone-compliance')).json()) as any
  expect(got.settings).toMatchObject({ hours: { from: 9, until: 12 }, helpMessage: 'Call us' })
  // and one bad stored end does not take the HELP words down with it
  await ctx.db.query(`UPDATE locations SET settings = jsonb_set(settings, '{phoneCompliance,quietFrom}', '20') WHERE id = $1`, [LOC])
  expect(readCompliance((await ctx.db.query<{ settings: unknown }>('SELECT settings FROM locations WHERE id=$1', [LOC]))[0]!.settings)).toMatchObject({ hours: { from: 8, until: 21 }, helpMessage: 'Call us' })
})

test('texting rules are owner-only, refuse widening or backwards hours, and drop forbidden characters', async () => {
  const ctx = await setup()
  expect((await put(ctx, 'agt', { quietFrom: 9 })).status).toBe(403)
  expect((await put(ctx, 'own', { quietFrom: 6 })).status).toBe(400)
  expect((await put(ctx, 'own', { quietUntil: 23 })).status).toBe(400)
  expect((await put(ctx, 'own', { quietFrom: 15, quietUntil: 12 })).status).toBe(400)
  const ok = await put(ctx, 'own', { quietFrom: 9, quietUntil: 17, helpMessage: 'Hi\u0000 there' })
  expect(ok.status).toBe(200)
  expect(((await ok.json()) as any).settings).toMatchObject({ hours: { from: 9, until: 17 }, helpMessage: 'Hi there' })
  const got = (await (await as(ctx, 'own').request('/phone-compliance')).json()) as any
  expect(got).toMatchObject({ locationName: 'Acme Plumbing', settings: { hours: { from: 9, until: 17 } } })
})

// ---- 10DLC status ----

function a2pFetch(brands: unknown[], campaigns: unknown[], fail = false, campaignStatus = 200) {
  return vi.fn(async (url: string) => {
    if (fail) return new Response('{}', { status: 401 })
    if (url.includes('BrandRegistrations')) return new Response(JSON.stringify({ data: brands }), { status: 200 })
    if (url.endsWith('/Services?PageSize=100')) return new Response(JSON.stringify({ services: [{ sid: 'MG1' }] }), { status: 200 })
    return new Response(JSON.stringify({ compliance: campaigns }), { status: campaignStatus })
  }) as unknown as typeof fetch
}
const a2p = (fetchImpl: typeof fetch) => createTwilioA2p({ accountSid: SID, authToken: TOKEN, fetchImpl })

test('the 10DLC summary reads registered, pending, failed or not registered from Twilio', async () => {
  const brand = (status: string) => ({ sid: 'BN1', status, brand_type: 'STANDARD' })
  const camp = (campaign_status: string) => ({ sid: 'QE1', campaign_status, us_app_to_person_usecase: 'MIXED' })
  expect((await a2p(a2pFetch([brand('APPROVED')], [camp('VERIFIED')])).status()).summary).toBe('registered')
  expect((await a2p(a2pFetch([brand('APPROVED')], [camp('IN_PROGRESS')])).status()).summary).toBe('pending')
  expect((await a2p(a2pFetch([brand('PENDING')], [])).status()).summary).toBe('pending')
  expect((await a2p(a2pFetch([brand('FAILED')], [camp('FAILED')])).status()).summary).toBe('failed')
  expect((await a2p(a2pFetch([], [])).status()).summary).toBe('not_registered')
  expect((await a2p(a2pFetch([brand('APPROVED')], [])).status()).summary).toBe('brand_approved')
})

test('a failed campaign lookup is not read as "not registered", but a service with none (404) is', async () => {
  await expect(a2p(a2pFetch([], [], false, 429)).status()).rejects.toThrow()
  expect((await a2p(a2pFetch([], [], false, 404)).status()).summary).toBe('not_registered')
})

test('the 10DLC route reports status without a login problem for the agents, says unknown without keys, and hides Twilio errors', async () => {
  const ctx = await setup()
  const fake = (f: typeof fetch) => (cfg: { accountSid: string; authToken: string }) => createTwilioA2p({ ...cfg, fetchImpl: f })
  const ok = (await (await as(ctx, 'agt', fake(a2pFetch([{ sid: 'BN1', status: 'APPROVED' }], [{ sid: 'QE1', campaign_status: 'VERIFIED' }]))).request('/phone-compliance/a2p')).json()) as any
  expect(ok.summary).toBe('registered')
  const bad = await as(ctx, 'own', fake(a2pFetch([], [], true))).request('/phone-compliance/a2p')
  expect(bad.status).toBe(502)
  expect(JSON.stringify(await bad.json())).not.toContain(TOKEN)
  vi.stubEnv('CMPCO_TWILIO_AUTH_TOKEN', '')
  expect(((await (await as(ctx, 'own').request('/phone-compliance/a2p')).json()) as any).summary).toBe('unknown')
})
