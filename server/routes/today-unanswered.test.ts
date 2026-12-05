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

// Today's unanswered list: open conversations where the customer wrote last and no reply was sent
// (workflows/design/CONTEXT.md). Real SQL and routes; only the AI and Chatwoot are stand-ins.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
const LOC = 'loc_test'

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

const list = async (t: Awaited<ReturnType<typeof setup>>) =>
  (await t.call('GET', 'conversations/unanswered')).json.conversations as any[]
let key = 0
const reply = (t: Awaited<ReturnType<typeof setup>>, id: string, body: string) =>
  t.call('POST', `conversations/${id}/messages`, { body, sendKey: `send-key-${++key}` })

test('a customer text with no reply shows, longest waiting first, with who wrote and what', async () => {
  const t = await setup()
  const a = await t.texts('Is it still available?', '+15550100111')
  const b = await t.texts('What is your best price?', '+15550100222')
  const r = await t.call('GET', 'conversations/unanswered')
  expect(r.status).toBe(200)
  expect(r.json.conversations.map((c: any) => c.id)).toEqual([a.conversationId, b.conversationId])
  expect(r.json.conversations[0]).toMatchObject({
    contact_id: a.contactId, contact_name: 'Texting Person', last_message: 'Is it still available?',
  })
  expect(typeof r.json.conversations[0].last_message_at).toBe('string')
})

test('a sent reply takes it off; a new customer text puts it back', async () => {
  const t = await setup()
  const a = await t.texts('Is it still available?')
  const sent = await reply(t, a.conversationId, 'Yes it is')
  expect(sent.status).toBe(200)
  expect(await list(t)).toEqual([])
  await t.texts('Great, when can I see it?')
  expect((await list(t)).map((c) => c.last_message)).toEqual(['Great, when can I see it?'])
})

test('a reply that was not sent, failed or is still unconfirmed does not count as an answer', async () => {
  const t = await setup()
  const a = await t.texts('Hello?')
  await reply(t, a.conversationId, 'Hi')
  for (const status of ['not_sent', 'failed', 'uncertain', 'sending']) {
    await t.db.query("UPDATE messages SET status = $1 WHERE direction = 'outbound'", [status])
    expect((await list(t)).map((c) => c.id), status).toEqual([a.conversationId])
  }
})

test('a closed conversation is not waiting on anyone', async () => {
  const t = await setup()
  const a = await t.texts('Thanks, all set')
  await t.db.query("UPDATE conversations SET status = 'closed' WHERE id = $1", [a.conversationId])
  expect(await list(t)).toEqual([])
})

test("another location's conversations never show", async () => {
  const t = await setup()
  await t.texts('Hi')
  expect(await list(t)).toHaveLength(1)
  await t.db.query("INSERT INTO locations (id, name, slug) VALUES ('loc_other','loc_other','other')")
  for (const table of ['contacts', 'conversations', 'messages', 'reply_drafts']) {
    await t.db.query(`UPDATE ${table} SET location_id = 'loc_other'`)
  }
  expect(await list(t)).toEqual([])
})
