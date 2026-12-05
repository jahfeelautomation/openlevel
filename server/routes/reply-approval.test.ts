import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { seedDatabase } from '../../db/seed'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { handleAgentReply } from '../jobs/agent-reply'
import { type ChatwootSendParams, sendChatwootMessage } from '../lib/chatwoot-client'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
const LOC = 'loc_test'
const OTHER = 'loc_other'

beforeEach(() => {
  vi.stubEnv('TEST_ANTHROPIC_API_KEY', 'stub')
  vi.stubEnv('TEST_CHATWOOT_API_TOKEN', 'stub')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

interface Draft {
  id: string
  draft_text: string
  inbound_message_id: string
  status: string
  outdated: boolean
}

/** The whole path: webhook, draft job and routes, on real SQL. Only the AI and the provider are stand-ins. */
async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  for (const id of [LOC, OTHER]) {
    await db.query('INSERT INTO locations (id, name, slug) VALUES ($1,$1,$2)', [id, id === LOC ? 'test' : 'other'])
  }
  await db.query(
    "INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op1','op1@example.test','Op','owner','x')",
  )
  for (const id of [LOC, OTHER]) {
    await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op1',$1)", [id])
  }
  await db.query("INSERT INTO channel_links (id, location_id, provider, inbox_id, config) VALUES ('ch1',$1,'chatwoot','1',$2)", [
    LOC,
    JSON.stringify({ baseUrl: 'https://chat.example.test', accountId: '1', tokenSecretName: 'test:chatwoot:api_token' }),
  ])

  let aiCalls = 0
  const provider = vi.fn(async (_p: ChatwootSendParams) => ({ externalId: `out-${provider.mock.calls.length}` }))
  const claude = {
    createMessage: vi.fn(async (_input: { messages: unknown[] }) => ({
      stopReason: 'end_turn' as const,
      content: [{ type: 'text' as const, text: `AI reply ${++aiCalls}` }],
    })),
  }
  const deps = { db, claude, sendMessage: provider, sendTimeoutMs: 50 }
  const app = createApp({
    ...deps,
    sessionSecret: SECRET,
    webhookSecret: 'hook',
    secure: false,
    onInbound: async (e) => {
      await handleAgentReply(deps, e)
    },
  })

  const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op1' }, SECRET)}`
  const call = async (method: string, path: string, body?: unknown, loc = LOC) => {
    const res = await app.request(`/api/loc/${loc}/conversations/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  const customerSays = async (id: string, content: string) => {
    const res = await app.request('/api/webhooks/chatwoot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-secret': 'hook' },
      body: JSON.stringify({
        event: 'message_created',
        message_type: 'incoming',
        id,
        content,
        conversation: { id: 'conv-ext' },
        inbox: { id: '1' },
        sender: { name: 'Test Person', email: 'test.person@example.test' },
      }),
    })
    return (await res.json()) as { conversationId: string; messageId: string }
  }
  const drafts = async (conv: string) =>
    ((await call('GET', `${conv}/reply-drafts`)).json?.drafts ?? []) as Draft[]
  const approve = (conv: string, id: string, text: string, loc = LOC) =>
    call('POST', `${conv}/reply-drafts/${id}/approve`, { text }, loc)
  const outbound = (conv: string) =>
    db.query<{ id: string; body: string; status: string; external_id: string | null; author_id: string | null }>(
      "SELECT id, body, status, external_id, author_id FROM messages WHERE conversation_id=$1 AND direction='outbound' ORDER BY created_at",
      [conv],
    )
  /** A conversation with one customer message and its waiting draft. */
  const waiting = async () => {
    const { conversationId: conv } = await customerSays('m1', 'Can you come Tuesday?')
    const [draft] = await drafts(conv)
    return { conv, draft: draft! }
  }
  const send = (conv: string, body: string, sendKey?: string, loc = LOC) =>
    call('POST', `${conv}/messages`, { body, sendKey }, loc)
  const sentEvents = async () =>
    (
      await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM timeline_events WHERE type='message' AND payload->>'direction'='outbound'",
      )
    )[0]!.n
  return { db, deps, provider, claude, call, customerSays, drafts, approve, outbound, waiting, send, sentEvents }
}

test('a newer customer message makes the old draft impossible to approve', async () => {
  const t = await setup()
  const first = await t.customerSays('m1', 'Can you come Tuesday?')
  const conv = first.conversationId
  const [old] = await t.drafts(conv)
  expect(old).toMatchObject({ inbound_message_id: first.messageId, status: 'waiting', outdated: false })

  const second = await t.customerSays('m2', 'Actually, Wednesday')
  const all = await t.drafts(conv)
  expect(all.find((d) => d.id === old!.id)).toMatchObject({ outdated: true })
  expect(all.find((d) => d.inbound_message_id === second.messageId)).toMatchObject({ outdated: false })

  const res = await t.approve(conv, old!.id, old!.draft_text)
  expect(res.status).toBe(409)
  expect(t.provider).not.toHaveBeenCalled()
  expect(await t.outbound(conv)).toEqual([])
})

test('the demo data has one timeline event for each customer message', async () => {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await seedDatabase(db)
  const extra = await db.query(
    "SELECT ref_id FROM timeline_events WHERE ref_table='messages' GROUP BY ref_id HAVING count(*) > 1",
  )
  expect(extra).toEqual([])
})

test('approving sends the edited text and records who approved it', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  const res = await t.approve(conv, draft.id, 'Yes, 10am Tuesday.')
  expect(res.status).toBe(200)
  expect(t.provider).toHaveBeenCalledTimes(1)
  expect(t.provider.mock.calls[0]![0]).toMatchObject({ conversationId: 'conv-ext', content: 'Yes, 10am Tuesday.' })
  expect(await t.outbound(conv)).toEqual([
    expect.objectContaining({ body: 'Yes, 10am Tuesday.', status: 'sent', external_id: 'out-1', author_id: 'op1' }),
  ])
  expect(await t.sentEvents()).toBe(1)
  expect(await t.drafts(conv)).toEqual([])
})

test('the message is saved as sending before the provider is called', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  let saved: unknown
  t.provider.mockImplementationOnce(async () => {
    saved = await t.outbound(conv)
    return { externalId: 'out-1' }
  })
  await t.approve(conv, draft.id, draft.draft_text)
  expect(saved).toEqual([expect.objectContaining({ status: 'sending', external_id: null })])
})

test('approving twice at once, then again, sends once', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  const both = await Promise.all([t.approve(conv, draft.id, 'Yes.'), t.approve(conv, draft.id, 'Yes.')])
  const again = await t.approve(conv, draft.id, 'Yes.')
  expect(t.provider).toHaveBeenCalledTimes(1)
  expect(both.every((r) => r.status === 200 || r.status === 202)).toBe(true)
  expect(again.status).toBe(200)
  expect(new Set([...both, again].map((r) => r.json.message.id)).size).toBe(1)
  expect(await t.outbound(conv)).toHaveLength(1)
})

test('approving again with different text is refused', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  await t.approve(conv, draft.id, 'Yes.')
  expect((await t.approve(conv, draft.id, 'No.')).status).toBe(409)
  expect(t.provider).toHaveBeenCalledTimes(1)
})

test('a send with no answer becomes uncertain and is never sent again', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  t.provider.mockImplementationOnce(() => new Promise(() => {}))
  const first = await t.approve(conv, draft.id, 'Yes.')
  expect(first.status).toBe(202)
  expect(first.json.message.status).toBe('uncertain')
  const again = await t.approve(conv, draft.id, 'Yes.')
  expect(again.status).toBe(202)
  expect(t.provider).toHaveBeenCalledTimes(1)
  expect(await t.outbound(conv)).toEqual([expect.objectContaining({ status: 'uncertain', external_id: null })])
  expect(await t.sentEvents()).toBe(0)
})

test('only a clear refusal from the provider counts as not sent', async () => {
  const answer = (status: number) =>
    sendChatwootMessage(
      { baseUrl: 'https://chat.example.test', accountId: '1', conversationId: '1', token: 't', content: 'x' },
      (async () => new Response('{}', { status })) as typeof fetch,
    )
  for (const [code, status, saved] of [
    [422, 422, 'failed'],
    [500, 202, 'uncertain'],
    [408, 202, 'uncertain'],
  ] as const) {
    const t = await setup()
    const { conv, draft } = await t.waiting()
    t.provider.mockImplementationOnce(() => answer(code) as never)
    const res = await t.approve(conv, draft.id, 'Yes.')
    expect([code, res.status]).toEqual([code, status])
    expect(await t.outbound(conv)).toEqual([expect.objectContaining({ status: saved })])
    expect(await t.sentEvents()).toBe(0)
  }
})

test('if the provider accepts but the save fails, the message is uncertain and is not sent again', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  const query = t.db.query.bind(t.db)
  let broken = true
  vi.spyOn(t.db, 'query').mockImplementation(((sql: string, params?: unknown[]) => {
    if (broken && params?.includes('out-1')) {
      broken = false
      return Promise.reject(new Error('forced save failure'))
    }
    return query(sql, params)
  }) as typeof t.db.query)
  expect((await t.approve(conv, draft.id, 'Yes.')).status).toBe(202)
  expect((await t.approve(conv, draft.id, 'Yes.')).status).toBe(202)
  expect(broken).toBe(false)
  expect(t.provider).toHaveBeenCalledTimes(1)
  expect(await t.outbound(conv)).toEqual([expect.objectContaining({ status: 'uncertain' })])
})

test('a channel setup problem does not use up the draft', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  vi.stubEnv('TEST_CHATWOOT_API_TOKEN', '')
  expect((await t.approve(conv, draft.id, 'Yes.')).status).toBe(400)
  expect(await t.drafts(conv)).toHaveLength(1)
  expect(await t.outbound(conv)).toEqual([])
})

test('another location cannot see or approve a draft', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  expect((await t.call('GET', `${conv}/reply-drafts`, undefined, OTHER)).json.drafts).toEqual([])
  expect((await t.approve(conv, draft.id, 'Yes.', OTHER)).status).toBe(404)
  expect((await t.drafts(conv))[0]!.status).toBe('waiting')
  expect(t.provider).not.toHaveBeenCalled()
})

test('repeating a manual send with the same key sends once', async () => {
  const t = await setup()
  const { conv } = await t.waiting()
  const both = await Promise.all([t.send(conv, 'Hello', 'key-0001'), t.send(conv, 'Hello', 'key-0001')])
  const again = await t.send(conv, 'Hello', 'key-0001')
  expect(again.status).toBe(200)
  expect(new Set([...both, again].map((r) => r.json.message.id)).size).toBe(1)
  expect(t.provider).toHaveBeenCalledTimes(1)

  expect((await t.send(conv, 'Different text', 'key-0001')).status).toBe(409)
  expect(t.provider).toHaveBeenCalledTimes(1)
})

test('a manual send key cannot collide with an approval key', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  await t.send(conv, 'Hello', `draft:${draft.id}`)
  const rows = await t.db.query<{ send_key: string }>('SELECT send_key FROM messages WHERE send_key IS NOT NULL')
  expect(rows).toEqual([{ send_key: `manual:draft:${draft.id}` }])
})

test('a manual send with no answer becomes uncertain and its key is never sent again', async () => {
  const t = await setup()
  const { conv } = await t.waiting()
  t.provider.mockImplementationOnce(() => new Promise(() => {}))
  expect((await t.send(conv, 'Hello', 'key-0001')).status).toBe(202)
  expect((await t.send(conv, 'Hello', 'key-0001')).status).toBe(202)
  expect(t.provider).toHaveBeenCalledTimes(1)
})

test('a manual reply replaces the waiting draft', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  expect((await t.send(conv, 'I will handle this one.')).status).toBe(200)
  expect(await t.drafts(conv)).toEqual([])
  expect((await t.approve(conv, draft.id, draft.draft_text)).status).toBe(409)
  expect(t.provider).toHaveBeenCalledTimes(1)
})

test('approving the new draft clears older drafts from review', async () => {
  const t = await setup()
  const { conv } = await t.waiting()
  await t.customerSays('m2', 'Actually, Wednesday')
  const current = (await t.drafts(conv)).find((d) => !d.outdated)!
  expect((await t.approve(conv, current.id, 'Wednesday works.')).status).toBe(200)
  expect(await t.drafts(conv)).toEqual([])
})

test('a rejected draft cannot be sent, and only a person can ask for another', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  const reject = (loc?: string) => t.call('POST', `${conv}/reply-drafts/${draft.id}/reject`, undefined, loc)
  expect((await reject(OTHER)).status).toBe(404)
  expect((await reject()).status).toBe(200)
  expect((await reject()).status).toBe(409)
  expect((await t.approve(conv, draft.id, draft.draft_text)).status).toBe(409)
  const [row] = await t.db.query('SELECT status, decided_by FROM reply_drafts WHERE id=$1', [draft.id])
  expect(row).toEqual({ status: 'rejected', decided_by: 'op1' })

  const job = await handleAgentReply(t.deps, {
    locationId: LOC,
    conversationId: conv,
    contactId: null,
    messageId: draft.inbound_message_id,
  })
  expect(job.skipped).toBeTruthy()
  expect(t.claude.createMessage).toHaveBeenCalledTimes(1)
  expect(await t.drafts(conv)).toEqual([])

  const asked = await t.call('POST', `${conv}/draft`)
  expect(asked.status).toBe(200)
  expect(asked.json).toMatchObject({ text: 'AI reply 2', draft: { status: 'waiting', outdated: false } })
  expect(await t.drafts(conv)).toEqual([expect.objectContaining({ id: asked.json.draft.id })])
  expect(t.provider).not.toHaveBeenCalled()
})

test('asking for a draft returns the waiting one, and is refused when there is nothing to answer', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  const asked = await t.call('POST', `${conv}/draft`)
  expect(asked.json.draft.id).toBe(draft.id)
  expect(t.claude.createMessage).toHaveBeenCalledTimes(1)

  await t.approve(conv, draft.id, 'Yes.')
  expect((await t.call('POST', `${conv}/draft`)).status).toBe(409)

  await t.db.query(
    "INSERT INTO conversations (id, location_id, channel, provider, external_id) VALUES ('empty',$1,'chatwoot','chatwoot','empty-ext')",
    [LOC],
  )
  expect((await t.call('POST', 'empty/draft')).status).toBe(409)
  expect(t.claude.createMessage).toHaveBeenCalledTimes(1)
})

test('a job for an older message stops before calling the AI', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  await t.customerSays('m2', 'Actually, Wednesday')
  // The older job never saved a draft, so only the newest-message check can stop it.
  await t.db.query('DELETE FROM reply_drafts WHERE id=$1', [draft.id])
  t.claude.createMessage.mockClear()
  const job = await handleAgentReply(t.deps, {
    locationId: LOC,
    conversationId: conv,
    contactId: null,
    messageId: draft.inbound_message_id,
  })
  expect(job.skipped).toBeTruthy()
  expect(t.claude.createMessage).not.toHaveBeenCalled()
})

test('a draft is dropped if the customer writes again while the AI is working', async () => {
  const t = await setup()
  let second: { conversationId: string; messageId: string } | undefined
  t.claude.createMessage.mockImplementationOnce(async () => {
    second = await t.customerSays('m2', 'Actually, Wednesday')
    return { stopReason: 'end_turn' as const, content: [{ type: 'text' as const, text: 'Too late' }] }
  })
  const { conversationId: conv } = await t.customerSays('m1', 'Can you come Tuesday?')
  const all = await t.drafts(conv)
  expect(all).toHaveLength(1)
  expect(all[0]).toMatchObject({ inbound_message_id: second!.messageId, outdated: false })
  expect(all[0]!.draft_text).not.toBe('Too late')
})

test('a person records whether an uncertain message was sent', async () => {
  for (const [outcome, status, events] of [
    ['sent', 'sent', 1],
    ['not_sent', 'failed', 0],
  ] as const) {
    const t = await setup()
    const { conv, draft } = await t.waiting()
    t.provider.mockImplementationOnce(() => new Promise(() => {}))
    const id = (await t.approve(conv, draft.id, 'Yes.')).json.message.id
    const listed = (await t.call('GET', conv)).json.messages.find((m: { id: string }) => m.id === id)
    expect(listed).toMatchObject({ status: 'uncertain', needs_check: true })

    const resolve = (loc?: string) => t.call('POST', `${conv}/messages/${id}/resolve`, { outcome }, loc)
    expect((await resolve(OTHER)).status).toBe(404)
    expect((await resolve()).status).toBe(200)
    expect((await resolve()).status).toBe(409)
    const [row] = await t.db.query('SELECT status, resolved_by, resolved_at FROM messages WHERE id=$1', [id])
    expect(row).toMatchObject({ status, resolved_by: 'op1', resolved_at: expect.anything() })
    expect(await t.sentEvents()).toBe(events)
    expect(t.provider).toHaveBeenCalledTimes(1)
  }
})

test('a message stuck on sending can be checked after two minutes, not before', async () => {
  const t = await setup()
  const { conv } = await t.waiting()
  await t.db.query(
    `INSERT INTO messages (id, location_id, conversation_id, direction, body, status, created_at) VALUES
     ('fresh',$1,$2,'outbound','x','sending', now()),
     ('stuck',$1,$2,'outbound','x','sending', now() - interval '3 minutes')`,
    [LOC, conv],
  )
  const messages = (await t.call('GET', conv)).json.messages as { id: string; needs_check: boolean }[]
  expect(messages.find((m) => m.id === 'fresh')!.needs_check).toBe(false)
  expect(messages.find((m) => m.id === 'stuck')!.needs_check).toBe(true)
  const resolve = (id: string) => t.call('POST', `${conv}/messages/${id}/resolve`, { outcome: 'not_sent' })
  expect((await resolve('fresh')).status).toBe(409)
  expect((await resolve('stuck')).status).toBe(200)
  expect(t.provider).not.toHaveBeenCalled()
})

test('a late provider result cannot overwrite what a person recorded', async () => {
  const t = await setup()
  const { conv, draft } = await t.waiting()
  t.provider.mockImplementationOnce(async () => {
    await t.db.query("UPDATE messages SET created_at = now() - interval '3 minutes' WHERE status='sending'")
    const [m] = await t.outbound(conv)
    await t.call('POST', `${conv}/messages/${m!.id}/resolve`, { outcome: 'not_sent' })
    return { externalId: 'late' }
  })
  await t.approve(conv, draft.id, 'Yes.')
  expect(await t.outbound(conv)).toEqual([expect.objectContaining({ status: 'failed', external_id: null })])
})

test('an autonomous retry never sends again or reruns the AI, even after an uncertain send', async () => {
  const t = await setup()
  await t.db.query(`UPDATE locations SET settings = '{"replyMode":"autonomous"}' WHERE id=$1`, [LOC])
  t.provider.mockImplementationOnce(() => new Promise(() => {}))
  const { conversationId, messageId } = await t.customerSays('m1', 'Hello?')
  const retry = await handleAgentReply(t.deps, { locationId: LOC, conversationId, contactId: null, messageId })
  expect(retry).toMatchObject({ mode: 'autonomous', skipped: expect.any(String) })
  expect(t.provider).toHaveBeenCalledTimes(1)
  expect(t.claude.createMessage).toHaveBeenCalledTimes(1)
  expect(await t.outbound(conversationId)).toEqual([expect.objectContaining({ status: 'uncertain' })])
})

test('the AI never sees an old unsent draft as something the business said', async () => {
  const t = await setup()
  const { conversationId } = await t.customerSays('m1', 'Hello?')
  const [c] = await t.db.query<{ contact_id: string }>('SELECT contact_id FROM conversations WHERE id=$1', [
    conversationId,
  ])
  await t.db.query(
    `INSERT INTO timeline_events (id, location_id, contact_id, type, payload)
     VALUES ('old-draft',$1,$2,'agent_draft','{"direction":"outbound","body":"NEVER SENT"}')`,
    [LOC, c!.contact_id],
  )
  t.claude.createMessage.mockClear()
  await t.customerSays('m2', 'Still there?')
  expect(t.claude.createMessage).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(t.claude.createMessage.mock.calls[0]![0].messages)).not.toContain('NEVER SENT')
})
