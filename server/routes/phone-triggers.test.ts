import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { Alert } from '../notifications/deliver'
import { PgliteDatabase } from '../db/pglite-database'
import { type WorkflowEvent, dispatchWorkflowEvent } from '../jobs/workflow-dispatcher'
import { TRIGGER_LABELS, TRIGGER_TYPES } from '../lib/automation-vocab'
import { callTrigger } from '../lib/call-triggers'
import { phoneSettings, setPhoneFeature } from '../lib/phone-settings'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'
import { createApp } from '../index'
import { inboundVoiceRoute } from './webhooks-voice-inbound'

// Call and text triggers (workflows/phone-triggers/CONTEXT.md). Real routes and SQL; a live automation per trigger
// proves a run really starts, once.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_trg'
const SID = 'AC00000000000000000000000000000000'
const TOKEN = 'test-auth-token-not-real'
const OURS = '+15550100999'
const CALLER = '+15550100111'
const ORIGIN = 'https://crm.example.test'
const VOICE = `/api/public/voice/inbound/twilio/${LOC}`
const SMS = `/api/public/sms/twilio/${LOC}`

beforeEach(() => {
  vi.stubEnv('TRGCO_TWILIO_ACCOUNT_SID', SID)
  vi.stubEnv('TRGCO_TWILIO_AUTH_TOKEN', TOKEN)
})
afterEach(() => vi.unstubAllEnvs())

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id,name,slug,client_slug,settings) VALUES ($1,$1,'trgco','trgco',$2)", [
    LOC,
    JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: OURS } }),
  ])
  await db.query("INSERT INTO operators (id,email,name,role,password_hash) VALUES ('own','o@x.test','Owner','owner','x')")
  await db.query("INSERT INTO contacts (id,location_id,name,phones) VALUES ('c1',$1,'Dana',ARRAY[$2])", [LOC, CALLER])
  await setPhoneFeature(db, LOC, 'inbound_calls', true, 'own')
  await setPhoneFeature(db, LOC, 'texting', true, 'own')
  const events: WorkflowEvent[] = []
  const alerts: Alert[] = []
  const notify = async (a: Alert) => void alerts.push(a)
  const dispatch = async (e: WorkflowEvent) => {
    events.push(e)
    await dispatchWorkflowEvent({ db }, e)
  }
  // one live automation per new trigger
  const ids: Record<string, string> = {}
  for (const t of ['call_received', 'call_missed', 'voicemail_left', 'text_failed'] as const) {
    const wf = await new WorkflowsRepo(db, LOC).create({ name: t, triggerType: t })
    await new WorkflowsRepo(db, LOC).update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, LOC).replaceAll(wf.id, [{ type: 'add_tag', config: { tag: 'phone' } }])
    ids[t] = wf.id
  }
  const voice = new Hono<AppEnv>()
  voice.route('/api/public/voice/inbound', inboundVoiceRoute({ db, dispatch, notify, now: () => new Date('2026-12-08T17:00:00Z') }))
  const app = createApp({ db, sessionSecret: 's', webhookSecret: 'w', secure: false, dispatch, notify })
  return { db, voice, app, events, alerts, ids }
}
type Ctx = Awaited<ReturnType<typeof setup>>

const sign = (url: string, p: Record<string, string>) =>
  createHmac('sha1', TOKEN).update(url + Object.keys(p).sort().map((k) => k + p[k]).join('')).digest('base64')
async function post(target: { request: Hono<AppEnv>['request'] }, path: string, params: Record<string, string>) {
  const url = `${ORIGIN}${path}`
  return target.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-proto': 'https', 'x-twilio-signature': sign(url, params) },
    body: new URLSearchParams(params).toString(),
  })
}
const call = (over: Record<string, string> = {}) => ({ AccountSid: SID, CallSid: 'CA1', From: CALLER, To: OURS, ...over })
const keys = (c: Ctx) => c.events.map((e) => e.eventKey)
const runs = async (db: Database, wf: string) => (await db.query('SELECT 1 FROM workflow_runs WHERE workflow_id=$1', [wf])).length

test('the four triggers are in the vocabulary with labels', () => {
  for (const t of ['call_received', 'call_missed', 'voicemail_left', 'text_failed']) {
    expect(TRIGGER_TYPES).toContain(t)
    expect(TRIGGER_LABELS[t as keyof typeof TRIGGER_LABELS]).toBeTruthy()
  }
})

test('which finished inbound calls start which trigger, and outgoing calls start none', () => {
  expect(callTrigger('inbound', 'completed')).toBe('call_received')
  expect(callTrigger('inbound', 'voicemail')).toBe('voicemail_left')
  for (const s of ['no-answer', 'busy', 'failed']) expect(callTrigger('inbound', s)).toBe('call_missed')
  expect(callTrigger('inbound', 'ringing')).toBeNull()
  expect(callTrigger('outbound', 'completed')).toBeNull()
  expect(callTrigger('outbound', 'no-answer')).toBeNull()
})

test('an answered call starts "Call answered" once, even when its status arrives again', async () => {
  const ctx = await setup()
  await post(ctx.voice, VOICE, call())
  await post(ctx.voice, `${VOICE}/dial-done`, call({ DialCallStatus: 'completed', DialCallDuration: '40' }))
  await post(ctx.voice, `${VOICE}/dial-done`, call({ DialCallStatus: 'completed', DialCallDuration: '40' }))
  expect(new Set(keys(ctx)).size).toBe(1) // the same key each time, so the second delivery starts nothing
  expect(ctx.events[0]).toMatchObject({ triggerType: 'call_received', contactId: 'c1', locationId: LOC })
  expect(ctx.events[0]!.eventKey).toMatch(/^call_received:call:/)
  expect(await runs(ctx.db, ctx.ids.call_received!)).toBe(1)
  expect(await runs(ctx.db, ctx.ids.call_missed!)).toBe(0)
})

test('a left voicemail starts "Voicemail left" once, and its transcript arriving later starts nothing', async () => {
  const ctx = await setup()
  const vm = call({ RecordingUrl: 'https://api.twilio.com/r/1', RecordingDuration: '12' })
  await post(ctx.voice, VOICE, call())
  await post(ctx.voice, `${VOICE}/voicemail-done`, vm)
  await post(ctx.voice, `${VOICE}/voicemail-done`, vm)
  await post(ctx.voice, `${VOICE}/transcription`, call({ TranscriptionText: 'Call me.', TranscriptionStatus: 'completed' }))
  expect(new Set(ctx.events.map((e) => e.triggerType))).toEqual(new Set(['voicemail_left']))
  expect(new Set(keys(ctx)).size).toBe(1)
  expect(await runs(ctx.db, ctx.ids.voicemail_left!)).toBe(1)
})

test('a caller who hangs up with no message starts "Call missed", and a new caller becomes a contact first', async () => {
  const ctx = await setup()
  await post(ctx.voice, VOICE, call({ CallSid: 'CA2', From: '+15550100777' }))
  await post(ctx.voice, `${VOICE}/voicemail-done`, call({ CallSid: 'CA2', From: '+15550100777', RecordingDuration: '0' }))
  expect(ctx.events).toHaveLength(1)
  expect(ctx.events[0]).toMatchObject({ triggerType: 'call_missed' })
  const [contact] = await ctx.db.query<{ id: string }>("SELECT id FROM contacts WHERE phones @> ARRAY['+15550100777']")
  expect(ctx.events[0]!.contactId).toBe(contact!.id)
  expect(await runs(ctx.db, ctx.ids.call_missed!)).toBe(1)
})

test('the status callback of the existing call webhook cannot start a second run for the same call', async () => {
  const ctx = await setup()
  await post(ctx.voice, VOICE, call())
  await post(ctx.voice, `${VOICE}/voicemail-done`, call({ RecordingUrl: 'https://api.twilio.com/r/1', RecordingDuration: '12' }))
  expect(new Set(keys(ctx)).size).toBe(1)
  // Twilio's own status callback for the same call afterwards
  const { CallsRepo } = await import('../repos/calls-repo')
  await new CallsRepo(ctx.db, LOC).upsertExternal({ provider: 'twilio', externalId: 'CA1', direction: 'inbound', status: 'completed', durationSeconds: 70 })
  const { recordFinishedCall } = await import('../lib/call-triggers')
  const id = (await ctx.db.query<{ id: string }>('SELECT id FROM calls'))[0]!.id
  expect(await recordFinishedCall(ctx.db, LOC, id, (e) => dispatchWorkflowEvent({ db: ctx.db }, e).then(() => undefined))).toBe(false)
  expect(await runs(ctx.db, ctx.ids.voicemail_left!)).toBe(1)
  expect(await runs(ctx.db, ctx.ids.call_received!)).toBe(0)
})

// Twilio sends a word, or that word spelled on a phone keypad, when the caller hides their number.
test.each(['anonymous', '+266696687'])('a missed call from a hidden number (%s) makes no blank contact and still alerts the team', async (From) => {
  const ctx = await setup()
  const before = await ctx.db.query('SELECT id FROM contacts')
  const hidden = { CallSid: 'CA9', From }
  await post(ctx.voice, VOICE, call(hidden))
  await post(ctx.voice, `${VOICE}/voicemail-done`, call({ ...hidden, RecordingDuration: '0' }))
  expect(ctx.events).toEqual([])
  expect(ctx.alerts).toMatchObject([{ locationId: LOC, kind: 'missed_call', target: { screen: 'calls' } }])
  expect(`${ctx.alerts[0]!.title} ${ctx.alerts[0]!.body}`).toContain('Unknown caller')
  expect(await ctx.db.query('SELECT id FROM contacts')).toEqual(before)
})

test('a missed call from a contact is left to its event, so the team is not alerted twice', async () => {
  const ctx = await setup()
  await post(ctx.voice, VOICE, call())
  await post(ctx.voice, `${VOICE}/voicemail-done`, call({ RecordingDuration: '0' }))
  expect(keys(ctx)).toHaveLength(1)
  expect(ctx.alerts).toEqual([])
})

// ---- text_failed ----

async function sentText(ctx: Ctx) {
  await ctx.db.query("INSERT INTO conversations (id,location_id,contact_id,channel,provider,external_id) VALUES ('cv',$1,'c1','sms','twilio','x|y')", [LOC])
  await ctx.db.query("INSERT INTO messages (id,location_id,conversation_id,contact_id,direction,channel,provider,external_id,status) VALUES ('m1',$1,'cv','c1','outbound','sms','twilio','SM1','sent')", [LOC])
}
const cb = (ctx: Ctx, status: string, extra: Record<string, string> = {}) =>
  post(ctx.app, `${SMS}/status`, { AccountSid: SID, MessageSid: 'SM1', MessageStatus: status, ...extra })

test('a text the carrier could not deliver starts "Text not delivered" once, with its contact', async () => {
  const ctx = await setup()
  await sentText(ctx)
  await cb(ctx, 'undelivered', { ErrorCode: '30003' })
  await cb(ctx, 'undelivered', { ErrorCode: '30003' })
  await cb(ctx, 'failed')
  expect(new Set(keys(ctx))).toEqual(new Set(['text_failed:message:m1']))
  expect(ctx.events[0]).toMatchObject({ triggerType: 'text_failed', contactId: 'c1', eventKey: 'text_failed:message:m1' })
  expect(await runs(ctx.db, ctx.ids.text_failed!)).toBe(1)
})

test('a second failed text to the same contact within a day starts no second run, so a text-again automation cannot loop', async () => {
  const ctx = await setup()
  await sentText(ctx)
  await ctx.db.query("INSERT INTO messages (id,location_id,conversation_id,contact_id,direction,channel,provider,external_id,status) VALUES ('m2',$1,'cv','c1','outbound','sms','twilio','SM2','sent')", [LOC])
  await cb(ctx, 'undelivered')
  await post(ctx.app, `${SMS}/status`, { AccountSid: SID, MessageSid: 'SM2', MessageStatus: 'undelivered' })
  expect(await runs(ctx.db, ctx.ids.text_failed!)).toBe(1)
  expect(new Set(keys(ctx))).toEqual(new Set(['text_failed:message:m1']))
})

test('an answered call from a number nobody has saved makes the contact and starts "Call answered"', async () => {
  const ctx = await setup()
  await post(ctx.voice, VOICE, call({ CallSid: 'CA7', From: '+15550100888' }))
  await post(ctx.voice, `${VOICE}/dial-done`, call({ CallSid: 'CA7', From: '+15550100888', DialCallStatus: 'completed', DialCallDuration: '30' }))
  expect(new Set(ctx.events.map((e) => e.triggerType))).toEqual(new Set(['call_received']))
  expect(await runs(ctx.db, ctx.ids.call_received!)).toBe(1)
})

test('delivered, sent and queued words start nothing, and an unknown message id starts nothing', async () => {
  const ctx = await setup()
  await sentText(ctx)
  for (const s of ['queued', 'sent', 'delivered']) await cb(ctx, s)
  await post(ctx.app, `${SMS}/status`, { AccountSid: SID, MessageSid: 'SM_nope', MessageStatus: 'undelivered' })
  expect(ctx.events).toHaveLength(0)
})

test('with texting off nothing starts, even for a failed text', async () => {
  const ctx = await setup()
  await sentText(ctx)
  await setPhoneFeature(ctx.db, LOC, 'texting', false, 'own')
  expect((await cb(ctx, 'undelivered')).status).toBe(404)
  expect(ctx.events).toHaveLength(0)
  expect((await phoneSettings(ctx.db, LOC)).texting.on).toBe(false)
})
