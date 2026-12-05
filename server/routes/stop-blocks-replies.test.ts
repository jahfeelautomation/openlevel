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

// No texts after STOP (workflows/opt-outs/CONTEXT.md, rules 19 to 25). Real SQL and routes; only the AI and
// Chatwoot are stand-ins.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
const LOC = 'loc_test'
const BLOCKED = 'This person texted STOP, so nothing can be texted to them. Only they can opt back in, by texting START.'

beforeEach(() => {
  vi.stubEnv('TEST_ANTHROPIC_API_KEY', 'stub')
  vi.stubEnv('TEST_CHATWOOT_API_TOKEN', 'stub')
})
afterEach(() => vi.unstubAllEnvs())

async function setup(mode: 'approve-first' | 'autonomous' = 'approve-first') {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug, settings) VALUES ($1,$1,'test',$2)", [LOC, JSON.stringify({ replyMode: mode })])
  await db.query("INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op_zoe','zoe@example.test','Zoe Park','owner','x')")
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_zoe',$1)", [LOC])
  await db.query("INSERT INTO channel_links (id, location_id, provider, inbox_id, config) VALUES ('ch1',$1,'chatwoot','1',$2)", [
    LOC,
    JSON.stringify({ baseUrl: 'https://chat.example.test', accountId: '1', tokenSecretName: 'test:chatwoot:api_token' }),
  ])
  const chatwoot = vi.fn(async (_p: ChatwootSendParams) => ({ externalId: `out-${chatwoot.mock.calls.length}` }))
  const claude = {
    createMessage: vi.fn(async () => ({ stopReason: 'end_turn' as const, content: [{ type: 'text' as const, text: 'AI reply' }] })),
  }
  const deps = { db, claude, sendMessage: chatwoot, sendTimeoutMs: 50 }
  const app = createApp({ ...deps, sessionSecret: SECRET, webhookSecret: 'hook', secure: false, onInbound: async (e) => { await handleAgentReply(deps, e) } })
  const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op_zoe' }, SECRET)}`
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/loc/${LOC}/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  let n = 0
  const texts = async (content: string, phone = '+15550100111') => {
    n++
    const res = await app.request('/api/webhooks/chatwoot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-secret': 'hook' },
      body: JSON.stringify({
        event: 'message_created', message_type: 'incoming', id: `m${n}`, content,
        conversation: { id: `conv-${phone}` }, inbox: { id: '1' }, sender: { name: 'Texting Person', phone_number: phone },
      }),
    })
    return (await res.json()) as { contactId: string; conversationId: string }
  }
  const outbound = async (id: string) =>
    db.query<{ body: string; status: string }>("SELECT body, status FROM messages WHERE conversation_id=$1 AND direction='outbound'", [id])
  const drafts = async (id: string) => (await call('GET', `conversations/${id}/reply-drafts`)).json.drafts as { id: string; draft_text: string; status: string }[]
  return { db, call, texts, outbound, drafts, chatwoot, claude }
}

test('after STOP, a team reply is refused, saved nowhere and never sent', async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('Hi')
  await t.texts('STOP')
  const r = await t.call('POST', `conversations/${id}/messages`, { body: 'Just checking in' })
  expect(r).toMatchObject({ status: 409, json: { error: BLOCKED } })
  expect(await t.outbound(id)).toEqual([])
  expect(t.chatwoot).not.toHaveBeenCalled()
})

test('after STOP, approving a draft written before it is refused, and the draft is not used up', async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('Is it still available?')
  const [draft] = await t.drafts(id)
  expect(draft).toBeDefined()
  await t.texts('STOP')
  const r = await t.call('POST', `conversations/${id}/reply-drafts/${draft!.id}/approve`, { text: draft!.draft_text })
  expect(r).toMatchObject({ status: 409, json: { error: BLOCKED } })
  expect(await t.outbound(id)).toEqual([])
  expect(t.chatwoot).not.toHaveBeenCalled()
  expect((await t.drafts(id)).find((d) => d.id === draft!.id)?.status).not.toBe('approved')
})

test('after STOP, the assistant drafts nothing for a new message, in either mode', async () => {
  for (const mode of ['approve-first', 'autonomous'] as const) {
    const t = await setup(mode)
    const { conversationId: id } = await t.texts('STOP')
    t.claude.createMessage.mockClear()
    await t.texts('why did you text me')
    expect(t.claude.createMessage).not.toHaveBeenCalled()
    expect(await t.drafts(id)).toEqual([])
    expect(await t.outbound(id)).toEqual([])
    expect(t.chatwoot).not.toHaveBeenCalled()
  }
})

test('an opt-out a person made also blocks replies', async () => {
  const t = await setup()
  const { conversationId: id, contactId } = await t.texts('Hi')
  expect((await t.call('POST', `contacts/${contactId}/opt-outs`, { channel: 'sms' })).status).toBeLessThan(300)
  expect((await t.call('POST', `conversations/${id}/messages`, { body: 'Hello' })).status).toBe(409)
  expect(t.chatwoot).not.toHaveBeenCalled()
})

test('after START, replies can be sent again', async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('STOP')
  await t.texts('START')
  const r = await t.call('POST', `conversations/${id}/messages`, { body: 'Welcome back' })
  expect(r.status).toBeLessThan(300)
  expect(t.chatwoot).toHaveBeenCalledTimes(1)
})

test('the conversation says whether texts are blocked, so the page can say why', async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('Hi')
  expect((await t.call('GET', `conversations/${id}`)).json.textOptedOut).toBe(false)
  await t.texts('STOP')
  expect((await t.call('GET', `conversations/${id}`)).json.textOptedOut).toBe(true)
})

test("another contact's STOP does not block this conversation", async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('Hi', '+15550100111')
  await t.texts('STOP', '+15550100222')
  expect((await t.call('POST', `conversations/${id}/messages`, { body: 'Hello' })).status).toBeLessThan(300)
})

test("a STOP saved in another location for the same number does not block texts here", async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('Hi')
  await t.db.query("INSERT INTO locations (id, name, slug) VALUES ('loc_other','loc_other','other')")
  await t.db.query("INSERT INTO opt_outs (location_id, channel, address, source) VALUES ('loc_other','sms','+15550100111','keyword')")
  expect((await t.call('POST', `conversations/${id}/messages`, { body: 'Hello' })).status).toBeLessThan(300)
})
