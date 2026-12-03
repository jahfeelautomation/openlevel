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

// Needs review: every AI reply waiting on a person, in one list (design/CONTEXT.md). Real SQL and routes; only the
// AI and Chatwoot are stand-ins.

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

test('the list shows every current AI reply waiting on a person, newest first, with who it is for and what they wrote', async () => {
  const t = await setup()
  const a = await t.texts('Is it still available?', '+15550100111')
  const b = await t.texts('What is your best price?', '+15550100222')
  const r = await t.call('GET', 'conversations/reply-drafts/waiting')
  expect(r.status).toBe(200)
  expect(r.json.drafts.map((d: any) => d.conversation_id)).toEqual([b.conversationId, a.conversationId])
  expect(r.json.drafts[0]).toMatchObject({ contact_name: 'Texting Person', customer_message: 'What is your best price?', outdated: false })
  expect(typeof r.json.drafts[0].draft_text).toBe('string')
})

test('approved, rejected and outdated drafts are not waiting on anyone', async () => {
  const t = await setup()
  const a = await t.texts('First question', '+15550100111')
  const b = await t.texts('Second question', '+15550100222')
  const c = await t.texts('Third question', '+15550100333')
  const [da] = await t.drafts(a.conversationId)
  const [db] = await t.drafts(b.conversationId)
  await t.call('POST', `conversations/${a.conversationId}/reply-drafts/${da!.id}/approve`, { text: da!.draft_text })
  await t.call('POST', `conversations/${b.conversationId}/reply-drafts/${db!.id}/reject`)
  await t.texts('Actually, one more thing', '+15550100333')
  const waiting = (await t.call('GET', 'conversations/reply-drafts/waiting')).json.drafts as any[]
  expect(waiting.map((d) => d.conversation_id)).toEqual([c.conversationId])
  expect(waiting[0].customer_message).toBe('Actually, one more thing')
})

test("another location's drafts never show", async () => {
  const t = await setup()
  await t.texts('Hi', '+15550100111')
  await t.db.query("INSERT INTO locations (id, name, slug) VALUES ('loc_other','loc_other','other')")
  expect((await t.call('GET', 'conversations/reply-drafts/waiting')).json.drafts).toHaveLength(1)
  // Move the whole conversation, so only the location filter can hide it.
  for (const table of ['contacts', 'conversations', 'messages', 'reply_drafts']) {
    await t.db.query(`UPDATE ${table} SET location_id = 'loc_other'`)
  }
  expect((await t.call('GET', 'conversations/reply-drafts/waiting')).json.drafts).toEqual([])
})
