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

// Assigning and closing conversations (workflows/conversation-assign/CONTEXT.md). Real SQL and routes.
// Only the AI and Chatwoot are stand-ins.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
const LOC = 'loc_test'
const OTHER = 'loc_other'

beforeEach(() => {
  vi.stubEnv('TEST_ANTHROPIC_API_KEY', 'stub')
  vi.stubEnv('TEST_CHATWOOT_API_TOKEN', 'stub')
})
afterEach(() => vi.unstubAllEnvs())

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  for (const id of [LOC, OTHER]) {
    await db.query('INSERT INTO locations (id, name, slug) VALUES ($1,$1,$2)', [id, id === LOC ? 'test' : 'other'])
  }
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('op_zoe','zoe@example.test','Zoe Park','owner','x'),
       ('op_al','al@example.test','Al Diaz','member','x'),
       ('op_out','out@example.test','Olga Out','owner','x')`,
  )
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_zoe',$1), ('op_al',$1), ('op_out',$2)", [LOC, OTHER])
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
  const app = createApp({ ...deps, sessionSecret: SECRET, webhookSecret: 'hook', secure: false, onInbound: async (e) => { await handleAgentReply(deps, e) } })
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
  const texts = async (phone: string, content: string, inbox = '1') => {
    n++
    const res = await app.request('/api/webhooks/chatwoot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-secret': 'hook' },
      body: JSON.stringify({
        event: 'message_created', message_type: 'incoming', id: `m${n}`, content,
        conversation: { id: `conv-${phone}-${inbox}` }, inbox: { id: inbox }, sender: { name: 'Texting Person', phone_number: phone },
      }),
    })
    return (await res.json()) as { contactId: string; conversationId: string }
  }
  const conv = async (id: string, who = 'op_zoe', loc = LOC) => (await call('GET', `conversations/${id}`, undefined, who, loc)).json?.conversation
  const listed = async () => (await call('GET', 'conversations')).json.conversations as { id: string; status: string; assignee: string | null }[]
  const rows = async (contactId: string, type: string) =>
    ((await call('GET', `contacts/${contactId}`)).json.timeline as { type: string; actor_type: string; actor_name: string }[]).filter((r) => r.type === type)
  return { db, call, texts, conv, listed, rows }
}

test('a conversation can be assigned to someone on this team, changed, and cleared', async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('+15550100111', 'Hi')
  expect((await t.call('PUT', `conversations/${id}/assignee`, { operatorId: 'op_al' })).status).toBe(200)
  expect((await t.conv(id)).assignee).toBe('op_al')
  expect((await t.call('PUT', `conversations/${id}/assignee`, { operatorId: 'op_zoe' })).status).toBe(200)
  expect((await t.conv(id)).assignee).toBe('op_zoe')
  expect((await t.call('PUT', `conversations/${id}/assignee`, { operatorId: null })).status).toBe(200)
  expect((await t.conv(id)).assignee).toBeNull()
})

test('someone not on this team cannot be assigned, and the assignee stays as it was', async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('+15550100111', 'Hi')
  await t.call('PUT', `conversations/${id}/assignee`, { operatorId: 'op_al' })
  for (const who of ['op_out', 'op_nobody']) {
    expect(await t.call('PUT', `conversations/${id}/assignee`, { operatorId: who })).toMatchObject({
      status: 400, json: { error: 'Pick someone on this team.' },
    })
  }
  expect((await t.conv(id)).assignee).toBe('op_al')
})

test('closing and reopening saves once each, and the activity says who did it', async () => {
  const t = await setup()
  const { conversationId: id, contactId } = await t.texts('+15550100111', 'Hi')
  const [a, b] = await Promise.all([t.call('POST', `conversations/${id}/close`), t.call('POST', `conversations/${id}/close`)])
  expect([a.status, b.status]).toEqual([200, 200])
  expect((await t.conv(id)).status).toBe('closed')
  expect(await t.rows(contactId, 'conversation_closed')).toEqual([expect.objectContaining({ actor_type: 'person', actor_name: 'Zoe Park' })])
  await t.call('POST', `conversations/${id}/reopen`, undefined, 'op_al')
  await t.call('POST', `conversations/${id}/reopen`, undefined, 'op_al')
  expect((await t.conv(id)).status).toBe('open')
  expect(await t.rows(contactId, 'conversation_reopened')).toEqual([expect.objectContaining({ actor_name: 'Al Diaz' })])
})

test('a new customer message reopens a closed conversation, and the assistant still drafts for it', async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('+15550100111', 'Hi')
  await t.call('POST', `conversations/${id}/close`)
  await t.texts('+15550100111', 'One more question')
  expect((await t.conv(id)).status).toBe('open')
  const drafts = (await t.call('GET', `conversations/${id}/reply-drafts`)).json.drafts
  expect(drafts.length).toBeGreaterThan(0)
})

test('the list says each conversation status and assignee', async () => {
  const t = await setup()
  const { conversationId: one } = await t.texts('+15550100111', 'Hi')
  const { conversationId: two } = await t.texts('+15550100222', 'Hello')
  await t.call('POST', `conversations/${one}/close`)
  await t.call('PUT', `conversations/${two}/assignee`, { operatorId: 'op_al' })
  const list = await t.listed()
  expect(list.find((c) => c.id === one)).toMatchObject({ status: 'closed', assignee: null })
  expect(list.find((c) => c.id === two)).toMatchObject({ status: 'open', assignee: 'op_al' })
})

test("another location's conversation cannot be assigned, closed or reopened", async () => {
  const t = await setup()
  const { conversationId: theirs } = await t.texts('+15550100777', 'Hi', '2')
  expect((await t.call('PUT', `conversations/${theirs}/assignee`, { operatorId: 'op_al' })).status).toBe(404)
  expect((await t.call('POST', `conversations/${theirs}/close`)).status).toBe(404)
  expect((await t.call('POST', `conversations/${theirs}/reopen`)).status).toBe(404)
  expect(await t.conv(theirs, 'op_out', OTHER)).toMatchObject({ status: 'open', assignee: null })
})

test('a request without operatorId is refused before anything changes', async () => {
  const t = await setup()
  const { conversationId: id } = await t.texts('+15550100111', 'Hi')
  expect((await t.call('PUT', `conversations/${id}/assignee`, {})).status).toBe(400)
  expect((await t.conv(id)).assignee).toBeNull()
})
