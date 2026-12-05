import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { handleAgentReply } from '../jobs/agent-reply'
import { runWorkflow } from '../jobs/workflow-runner'
import type { ChatwootSendParams } from '../lib/chatwoot-client'
import { sendOutboundMessage } from '../lib/outbound'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { TimelineRepo } from '../repos/timeline-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'

// Who made each activity row (workflows/who-made-it/CONTEXT.md). Real SQL and real routes.
// Only the AI and the message provider are stand-ins.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
const LOC = 'loc_test'
const OTHER = 'loc_other'

beforeEach(() => {
  vi.stubEnv('TEST_ANTHROPIC_API_KEY', 'stub')
  vi.stubEnv('TEST_CHATWOOT_API_TOKEN', 'stub')
})
afterEach(() => vi.unstubAllEnvs())

interface Row {
  id: string
  type: string
  payload: Record<string, unknown>
  actor_type: string | null
  actor_name: string | null
  approved: boolean
  approved_by_name: string | null
}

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
  await db.query(
    `INSERT INTO operator_locations (operator_id, location_id) VALUES
       ('op_zoe',$1), ('op_al',$1), ('op_out',$2)`,
    [LOC, OTHER],
  )
  await db.query(
    "INSERT INTO channel_links (id, location_id, provider, inbox_id, config) VALUES ('ch1',$1,'chatwoot','1',$2)",
    [LOC, JSON.stringify({ baseUrl: 'https://chat.example.test', accountId: '1', tokenSecretName: 'test:chatwoot:api_token' })],
  )

  const provider = vi.fn(async (_p: ChatwootSendParams) => ({ externalId: `out-${provider.mock.calls.length}` }))
  const claude = {
    createMessage: vi.fn(async () => ({
      stopReason: 'end_turn' as const,
      content: [{ type: 'text' as const, text: 'AI reply' }],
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

  const as = (operatorId: string) => `${SESSION_COOKIE}=${createSession({ operatorId }, SECRET)}`
  const call = async (method: string, path: string, body?: unknown, who = 'op_zoe') => {
    const res = await app.request(`/api/loc/${LOC}/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: as(who) },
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
    const { conversationId } = (await res.json()) as { conversationId: string }
    const [conv] = await db.query<{ contact_id: string }>('SELECT contact_id FROM conversations WHERE id=$1', [conversationId])
    return { conv: conversationId, contactId: conv!.contact_id }
  }
  const draftOf = async (conv: string) =>
    ((await call('GET', `conversations/${conv}/reply-drafts`)).json.drafts as { id: string }[])[0]!
  /** The activity exactly as the contact page receives it. */
  const timeline = async (contactId: string) =>
    (await call('GET', `contacts/${contactId}`)).json.timeline as Row[]
  const outboundRow = async (contactId: string) =>
    (await timeline(contactId)).find((r) => r.type === 'message' && r.payload.direction === 'outbound')
  return { db, deps, provider, call, customerSays, draftOf, timeline, outboundRow }
}

test('a customer message is saved as from the contact, and names nobody on the team', async () => {
  const t = await setup()
  const { contactId } = await t.customerSays('m1', 'Can you come Tuesday?')
  const [row] = await t.timeline(contactId)
  expect(row).toMatchObject({ type: 'message', actor_type: 'contact', actor_name: null, approved_by_name: null })
})

test('an approved assistant draft is saved as drafted by the assistant and approved by the person who approved it', async () => {
  const t = await setup()
  const { conv, contactId } = await t.customerSays('m1', 'Can you come Tuesday?')
  const draft = await t.draftOf(conv)
  const res = await t.call('POST', `conversations/${conv}/reply-drafts/${draft.id}/approve`, { text: 'Yes, Tuesday works.' })
  expect(res.status).toBe(200)
  expect(await t.outboundRow(contactId)).toMatchObject({
    actor_type: 'assistant',
    actor_name: null,
    approved: true,
    approved_by_name: 'Zoe Park',
  })
})

test('a message a person writes and sends is saved as theirs, with no approver', async () => {
  const t = await setup()
  const { conv, contactId } = await t.customerSays('m1', 'Hello?')
  const res = await t.call('POST', `conversations/${conv}/messages`, { body: 'Hi, this is Al.' }, 'op_al')
  expect(res.status).toBe(200)
  expect(await t.outboundRow(contactId)).toMatchObject({
    actor_type: 'person',
    actor_name: 'Al Diaz',
    approved_by_name: null,
  })
})

test('an assistant reply sent with no approval is saved as the assistant with no approver', async () => {
  const t = await setup()
  const { conv, contactId } = await t.customerSays('m1', 'Hello?')
  const result = await sendOutboundMessage(
    t.db,
    LOC,
    { conversationId: conv, body: 'Auto reply', authorType: 'agent', authorId: null, sendKey: null },
    t.deps,
  )
  expect(result.status).toBe(200)
  expect(await t.outboundRow(contactId)).toMatchObject({
    actor_type: 'assistant',
    actor_name: null,
    approved: false,
    approved_by_name: null,
  })
})

test('an unconfirmed send marked sent later keeps who sent and approved it, not who checked it', async () => {
  const t = await setup()
  const { conv, contactId } = await t.customerSays('m1', 'Can you come Tuesday?')
  const draft = await t.draftOf(conv)
  t.provider.mockImplementationOnce(() => new Promise(() => {}))
  const sent = await t.call('POST', `conversations/${conv}/reply-drafts/${draft.id}/approve`, { text: 'Yes.' })
  expect(sent.json.message.status).toBe('uncertain')
  expect(await t.outboundRow(contactId)).toBeUndefined()
  const checked = await t.call(
    'POST',
    `conversations/${conv}/messages/${sent.json.message.id}/resolve`,
    { outcome: 'sent' },
    'op_al',
  )
  expect(checked.status).toBe(200)
  expect(await t.outboundRow(contactId)).toMatchObject({ actor_type: 'assistant', approved_by_name: 'Zoe Park' })
})

test('an automation step is saved with its automation and shows that automation by name', async () => {
  const t = await setup()
  const { contactId } = await t.customerSays('m1', 'Hi')
  const workflows = new WorkflowsRepo(t.db, LOC)
  const wf = await workflows.create({ name: 'Welcome series', triggerType: 'contact_created' })
  await workflows.update(wf.id, { status: 'live' })
  await new WorkflowActionsRepo(t.db, LOC).replaceAll(wf.id, [{ type: 'send_sms', config: { body: 'Welcome!' } }])
  await runWorkflow(
    { db: t.db, now: () => new Date() },
    { locationId: LOC, workflowId: wf.id, contactId, triggerType: 'contact_created' },
  )
  const row = (await t.timeline(contactId)).find((r) => r.type === 'automation_action')
  expect(row).toMatchObject({ actor_type: 'automation', actor_name: 'Welcome series', approved_by_name: null })
})

test('a name shows only for someone with access to this location, and an automation only from this location', async () => {
  const t = await setup()
  const { contactId } = await t.customerSays('m1', 'Hi')
  const theirs = await new WorkflowsRepo(t.db, OTHER).create({ name: 'Other place automation', triggerType: 'contact_created' })
  const timeline = new TimelineRepo(t.db, LOC)
  await timeline.add({ contactId, type: 'note_a', actor: { type: 'person', operatorId: 'op_out' } })
  await timeline.add({ contactId, type: 'note_b', actor: { type: 'automation', workflowId: theirs.id } })
  await timeline.add({ contactId, type: 'note_c', actor: { type: 'assistant', approvedBy: 'op_out' } })
  await timeline.add({ contactId, type: 'note_d', actor: { type: 'person', operatorId: 'op_zoe' } })
  const rows = await t.timeline(contactId)
  const by = (type: string) => rows.find((r) => r.type === type)
  expect(by('note_a')).toMatchObject({ actor_type: 'person', actor_name: null })
  expect(by('note_b')).toMatchObject({ actor_type: 'automation', actor_name: null })
  expect(by('note_c')).toMatchObject({ actor_type: 'assistant', approved: true, approved_by_name: null })
  expect(by('note_d')).toMatchObject({ actor_type: 'person', actor_name: 'Zoe Park' })
})

test('a row saved before this change, or by code that cannot know, names nobody', async () => {
  const t = await setup()
  const { contactId } = await t.customerSays('m1', 'Hi')
  await t.db.query(
    "INSERT INTO timeline_events (id, location_id, contact_id, type, payload) VALUES ('old1',$1,$2,'old_row','{}')",
    [LOC, contactId],
  )
  await new TimelineRepo(t.db, LOC).add({ contactId, type: 'unknown_row', actor: null })
  const rows = await t.timeline(contactId)
  for (const type of ['old_row', 'unknown_row']) {
    expect(rows.find((r) => r.type === type)).toMatchObject({ actor_type: null, actor_name: null, approved_by_name: null })
  }
})

test('the contact page gets names only, never anyone\'s id, email or role', async () => {
  const t = await setup()
  const { conv, contactId } = await t.customerSays('m1', 'Hi')
  await t.call('POST', `conversations/${conv}/messages`, { body: 'Hello from Zoe' })
  const rows = await t.timeline(contactId)
  for (const row of rows) {
    expect(Object.keys(row)).not.toContain('actor_id')
    expect(Object.keys(row)).not.toContain('approved_by')
    expect(JSON.stringify(row)).not.toMatch(/op_zoe|zoe@example|owner/)
  }
})

test('who made each row never reaches the assistant, only what the row says', async () => {
  const t = await setup()
  const { conv } = await t.customerSays('m1', 'Hello?')
  await t.call('POST', `conversations/${conv}/messages`, { body: 'Hi, this is Al.' }, 'op_al')
  await t.customerSays('m2', 'Thanks Al')
  const calls = (t.deps.claude.createMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls
  expect(calls.length).toBeGreaterThan(1)
  const seen = JSON.stringify(calls.at(-1))
  expect(seen).toContain('Hi, this is Al.')
  expect(seen).not.toMatch(/Al Diaz|actor_|approved/)
})
