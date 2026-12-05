import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { handleAgentReply } from '../jobs/agent-reply'
import type { ChatwootSendParams } from '../lib/chatwoot-client'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

// Text and email opt-outs (workflows/opt-outs/CONTEXT.md). Real SQL, routes and provider adapters.
// Only the AI, Chatwoot and the network are stand-ins, so nothing can really be sent.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
const LOC = 'loc_test'
const OTHER = 'loc_other'

/** The campaign provider (Twilio and Brevo through the real adapters). Records who would get a message. */
const provider = vi.fn<(to: string) => Promise<Response>>()

beforeEach(() => {
  vi.stubEnv('TEST_ANTHROPIC_API_KEY', 'stub')
  vi.stubEnv('TEST_CHATWOOT_API_TOKEN', 'stub')
  vi.stubEnv('TEST_BREVO_API_KEY', 'stub')
  vi.stubEnv('TEST_TWILIO_ACCOUNT_SID', 'stub')
  vi.stubEnv('TEST_TWILIO_AUTH_TOKEN', 'stub')
  provider.mockReset()
  provider.mockImplementation(async () => new Response(JSON.stringify({ messageId: 'm1', sid: 's1' }), { status: 201 }))
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = String(init.body)
    const to = body.startsWith('{') ? JSON.parse(body).to[0].email : new URLSearchParams(body).get('To')
    return provider(to)
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function setup(replyMode: 'approve-first' | 'autonomous' = 'approve-first') {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  const sending = { emailProvider: 'brevo', fromEmail: 'from@example.test', smsProvider: 'twilio', smsFrom: '+15550100' }
  for (const id of [LOC, OTHER]) {
    await db.query('INSERT INTO locations (id, name, slug, settings) VALUES ($1,$1,$2,$3)', [
      id,
      id === LOC ? 'test' : 'other',
      JSON.stringify({ sending, replyMode }),
    ])
  }
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('op_zoe','zoe@example.test','Zoe Park','owner','x'), ('op_out','out@example.test','Olga Out','owner','x')`,
  )
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_zoe',$1), ('op_out',$2)", [LOC, OTHER])
  for (const [id, loc, inbox] of [['ch1', LOC, '1'], ['ch2', OTHER, '2']]) {
    await db.query("INSERT INTO channel_links (id, location_id, provider, inbox_id, config) VALUES ($1,$2,'chatwoot',$3,$4)", [
      id, loc, inbox,
      JSON.stringify({ baseUrl: 'https://chat.example.test', accountId: '1', tokenSecretName: 'test:chatwoot:api_token' }),
    ])
  }

  const chatwoot = vi.fn(async (_p: ChatwootSendParams) => ({ externalId: `out-${chatwoot.mock.calls.length}` }))
  const claude = {
    createMessage: vi.fn(async () => ({ stopReason: 'end_turn' as const, content: [{ type: 'text' as const, text: 'AI reply' }] })),
  }
  const deps = { db, claude, sendMessage: chatwoot, sendTimeoutMs: 50 }
  const app = createApp({
    ...deps,
    sessionSecret: SECRET,
    webhookSecret: 'hook',
    secure: false,
    onInbound: async (e) => {
      await handleAgentReply(deps, e)
    },
  })
  const as = (who: string) => `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}`
  const call = async (method: string, path: string, body?: unknown, who = 'op_zoe', loc = LOC) => {
    const res = await app.request(`/api/loc/${loc}/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: as(who) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  let n = 0
  /** A customer text through the real webhook. */
  const texts = async (phone: string, content: string, inbox = '1') => {
    n++
    const res = await app.request('/api/webhooks/chatwoot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-secret': 'hook' },
      body: JSON.stringify({
        event: 'message_created', message_type: 'incoming', id: `m${n}`, content,
        conversation: { id: `conv-${phone}-${inbox}` }, inbox: { id: inbox },
        sender: { name: 'Texting Person', phone_number: phone },
      }),
    })
    return (await res.json()) as { contactId: string; conversationId: string; messageId: string }
  }
  const contact = async (fields: { name: string; phone?: string; email?: string }, loc = LOC, who = 'op_zoe') =>
    (await call('POST', 'contacts', fields, who, loc)).json.contact.id as string
  const optOuts = async (contactId: string) => (await call('GET', `contacts/${contactId}`)).json.opt_outs as {
    channel: string; address: string; source: string
  }[]
  const rows = async (contactId: string, type: string) =>
    ((await call('GET', `contacts/${contactId}`)).json.timeline as { type: string; payload: any; actor_type: string; actor_name: string }[])
      .filter((r) => r.type === type)
  /** Start a campaign to everyone with a tag and return who the provider was asked to message. */
  const campaign = async (channel: 'sms' | 'email', tag: string) => {
    provider.mockClear()
    const id = (await call('POST', 'campaigns', { name: 'Offer', channel, subject: 'Hi', body: 'Hi {{first_name}}', audienceTag: tag })).json.campaign.id
    const sent = await call('POST', `campaigns/${id}/send`)
    const recipients = await db.query<{ contact_id: string; status: string; detail: string | null }>(
      'SELECT contact_id, status, detail FROM campaign_recipients WHERE campaign_id=$1', [id])
    return { sent, to: provider.mock.calls.map(([to]) => to).sort(), recipients }
  }
  return { db, deps, chatwoot, claude, call, texts, contact, optOuts, rows, campaign }
}

test('a customer who texts STOP is opted out of texts at that number, and the text itself is kept', async () => {
  const t = await setup()
  for (const [i, word] of [' Stop ', 'STOP.', 'unsubscribe', 'StopAll', 'cancel', 'END', 'quit', 'revoke', 'opt out', 'OPTOUT'].entries()) {
    const phone = `+1555010${String(i).padStart(4, '0')}`
    const { contactId } = await t.texts(phone, word)
    expect(await t.optOuts(contactId)).toEqual([expect.objectContaining({ channel: 'sms', address: phone, source: 'keyword' })])
    const [message] = await t.rows(contactId, 'message')
    expect(message!.payload.body).toBe(word)
  }
})

test('STOP inside a longer message does not opt anyone out', async () => {
  const t = await setup()
  const { contactId } = await t.texts('+15550100111', 'Please stop by Tuesday to look at the house')
  expect(await t.optOuts(contactId)).toEqual([])
})

test('the opt-out shows in the activity as from the customer, once, however many times they text STOP', async () => {
  const t = await setup()
  const { contactId } = await t.texts('+15550100111', 'STOP')
  await t.texts('+15550100111', 'stop')
  const rows = await t.rows(contactId, 'opted_out')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ actor_type: 'contact', payload: { channel: 'sms', address: '+15550100111', source: 'keyword' } })
})

test('texting START or UNSTOP opts them back in, and the activity says so', async () => {
  const t = await setup()
  const { contactId } = await t.texts('+15550100111', 'STOP')
  await t.texts('+15550100111', 'Start')
  expect(await t.optOuts(contactId)).toEqual([])
  await t.texts('+15550100111', 'STOP')
  await t.texts('+15550100111', 'unstop')
  expect(await t.optOuts(contactId)).toEqual([])
  expect(await t.rows(contactId, 'opted_in')).toHaveLength(2)
  expect((await t.rows(contactId, 'opted_in'))[0]).toMatchObject({ actor_type: 'contact' })
})

test('the assistant does not draft or send a reply to a STOP or START text', async () => {
  for (const mode of ['approve-first', 'autonomous'] as const) {
    const t = await setup(mode)
    const { conversationId } = await t.texts('+15550100111', 'STOP')
    await t.texts('+15550100111', 'START')
    expect(t.claude.createMessage).not.toHaveBeenCalled()
    expect(t.chatwoot).not.toHaveBeenCalled()
    expect((await t.call('GET', `conversations/${conversationId}/reply-drafts`)).json.drafts).toEqual([])
  }
})

test('an SMS campaign skips a number that texted STOP and says why; everyone else still gets it', async () => {
  const t = await setup()
  const { contactId: stopped } = await t.texts('+15550100111', 'STOP')
  const ok = await t.contact({ name: 'Ann Fine', phone: '+15550100222' })
  for (const id of [stopped, ok]) await t.call('POST', `contacts/${id}/tags`, { tag: 'offer' })
  const r = await t.campaign('sms', 'offer')
  expect(r.sent.status).toBe(200)
  expect(r.to).toEqual(['+15550100222'])
  expect(r.recipients.find((x) => x.contact_id === stopped)).toMatchObject({ status: 'skipped', detail: 'opted out' })
})

test('an opt-out follows the number: a contact whose main number is opted out is skipped, and a new number is not', async () => {
  const t = await setup()
  const { contactId } = await t.texts('+15550100111', 'STOP')
  await t.call('POST', `contacts/${contactId}/tags`, { tag: 'offer' })
  expect((await t.campaign('sms', 'offer')).to).toEqual([])
  const was = { name: 'Texting Person', phone: '+15550100111', email: null }
  expect((await t.call('PATCH', `contacts/${contactId}`, { phone: '5550100999', was })).status).toBe(200)
  expect((await t.campaign('sms', 'offer')).to).toEqual(['+15550100999'])
  expect(await t.optOuts(contactId)).toEqual([])
})

test("another location's opt-out does not count here, and this one's does not count there", async () => {
  const t = await setup()
  await t.texts('+15550100111', 'STOP', '2')
  const here = await t.contact({ name: 'Same Number', phone: '+15550100111' })
  await t.call('POST', `contacts/${here}/tags`, { tag: 'offer' })
  expect((await t.campaign('sms', 'offer')).to).toEqual(['+15550100111'])
  expect(await t.optOuts(here)).toEqual([])
})

test('someone who opts out after a campaign starts, before their turn, is skipped', async () => {
  const t = await setup()
  const first = await t.contact({ name: 'Ann First', phone: '+15550100222' })
  const later = await t.contact({ name: 'Bo Later', phone: '+15550100333' })
  for (const id of [first, later]) await t.call('POST', `contacts/${id}/tags`, { tag: 'offer' })
  let second = ''
  provider.mockImplementationOnce(async (to) => {
    second = to === '+15550100222' ? '+15550100333' : '+15550100222'
    await t.texts(second, 'STOP')
    return new Response(JSON.stringify({ sid: `s-${to}` }), { status: 201 })
  })
  const r = await t.campaign('sms', 'offer')
  expect(r.to).toHaveLength(1)
  expect(r.to).not.toContain(second)
  const skipped = second === '+15550100333' ? later : first
  expect(r.recipients.find((x) => x.contact_id === skipped)).toMatchObject({ status: 'skipped', detail: 'opted out' })
})

test('a person can opt a contact out of texts or email, and it shows who did it', async () => {
  const t = await setup()
  const id = await t.contact({ name: 'Ann Asked', phone: '+15550100222', email: 'Ann@Example.test' })
  expect((await t.call('POST', `contacts/${id}/opt-outs`, { channel: 'email' })).status).toBe(200)
  expect(await t.optOuts(id)).toEqual([expect.objectContaining({ channel: 'email', address: 'ann@example.test', source: 'person' })])
  const [row] = await t.rows(id, 'opted_out')
  expect(row).toMatchObject({ actor_type: 'person', actor_name: 'Zoe Park', payload: { channel: 'email', source: 'person' } })
  await t.call('POST', `contacts/${id}/tags`, { tag: 'offer' })
  expect((await t.campaign('email', 'offer')).to).toEqual([])
  expect((await t.campaign('sms', 'offer')).to).toEqual(['+15550100222'])
})

test('a person can undo an opt-out a person made, but never one the customer made', async () => {
  const t = await setup()
  const id = await t.contact({ name: 'Ann Asked', phone: '+15550100222' })
  await t.call('POST', `contacts/${id}/opt-outs`, { channel: 'sms' })
  expect((await t.call('DELETE', `contacts/${id}/opt-outs/sms`)).status).toBe(200)
  expect(await t.optOuts(id)).toEqual([])
  expect((await t.rows(id, 'opted_in'))[0]).toMatchObject({ actor_type: 'person', actor_name: 'Zoe Park' })

  await t.texts('+15550100222', 'STOP')
  const refused = await t.call('DELETE', `contacts/${id}/opt-outs/sms`)
  expect(refused).toMatchObject({ status: 409, json: { error: 'Only the customer can opt back in, by texting START.' } })
  expect(await t.optOuts(id)).toHaveLength(1)
})

test('a contact with no phone or email cannot be opted out of that channel, and another location cannot be touched', async () => {
  const t = await setup()
  const id = await t.contact({ name: 'Email Only', email: 'only@example.test' })
  expect(await t.call('POST', `contacts/${id}/opt-outs`, { channel: 'sms' })).toMatchObject({
    status: 400, json: { error: 'This contact has no phone number to opt out.' },
  })
  const theirs = await t.contact({ name: 'Elsewhere', phone: '+15550100777' }, OTHER, 'op_out')
  expect((await t.call('POST', `contacts/${theirs}/opt-outs`, { channel: 'sms' })).status).toBe(404)
  expect((await t.call('GET', `contacts/${theirs}`, undefined, 'op_out', OTHER)).json.opt_outs).toEqual([])
})

test("a customer's STOP takes over an opt-out a person made, so the person can no longer undo it", async () => {
  const t = await setup()
  const id = await t.contact({ name: 'Ann Asked', phone: '+15550100222' })
  await t.call('POST', `contacts/${id}/opt-outs`, { channel: 'sms' })
  await t.texts('+15550100222', 'STOP')
  expect(await t.optOuts(id)).toEqual([expect.objectContaining({ source: 'keyword' })])
  expect((await t.call('DELETE', `contacts/${id}/opt-outs/sms`)).status).toBe(409)
  expect(await t.optOuts(id)).toHaveLength(1)
})
