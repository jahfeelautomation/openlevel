import { FakeDatabase } from '../db/fake-database'
import { type ClaudeClient, DRAFT_MODEL } from '../jobs/agent-reply'
import { draftConversationReply } from './draft'

function fakeClaude(text = 'Happy to help — yes, we are open Saturday 9-5.') {
  const calls: { apiKey: string; model: string }[] = []
  const client: ClaudeClient = {
    // The draft path runs the engine read-only; this stub emits one text block and
    // no tool_use, so the loop returns the text without dispatching any tool.
    createMessage: async (input) => {
      calls.push({ apiKey: input.apiKey, model: input.model })
      return { stopReason: 'end_turn', content: [{ type: 'text', text }] }
    },
  }
  return { client, calls }
}

test('drafts with the per-client key + Haiku model and saves only a draft', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'locA', slug: 'Alex', client_slug: 'Alex', settings: {} }]) // getById
  db.enqueue([
    { id: 'conv1', location_id: 'locA', contact_id: 'c1', external_id: '55', latest_inbound_id: 'm-in' },
  ]) // conversations.get
  db.enqueue([]) // no earlier draft for this message
  db.enqueue([{ id: 't1', type: 'message', payload: { direction: 'inbound', body: 'Are you open Saturday?' } }]) // timeline
  db.enqueue([{ id: 'd1', status: 'waiting' }]) // save the draft

  const claude = fakeClaude()
  const res = await draftConversationReply(
    { db, claude: claude.client, resolveSecret: () => 'sk-ant-test' },
    'locA',
    'conv1',
  )

  expect(res).toMatchObject({ ok: true, status: 200 })
  expect(res.text).toMatch(/Saturday/)
  // model received the per-client key + the Haiku draft model (D-44)
  expect(claude.calls[0]).toEqual({ apiKey: 'sk-ant-test', model: DRAFT_MODEL })
  expect(res.draft).toMatchObject({ id: 'd1', outdated: false })
  // getById + conversations.get + earlier drafts + timeline list are reads; the only write is the draft
  expect(db.calls).toHaveLength(5)
  expect(db.calls.slice(0, 4).every((q) => !/INSERT|UPDATE|DELETE/i.test(q.sql))).toBe(true)
  expect(db.calls[4]?.sql).toContain('INSERT INTO reply_drafts')
  expect(db.calls[4]?.params).toEqual(expect.arrayContaining(['locA', 'conv1', 'm-in']))
})

test('404 when the conversation does not exist', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'locA', slug: 'Alex', client_slug: 'Alex', settings: {} }]) // getById
  db.enqueue([]) // conversations.get -> none
  const claude = fakeClaude()
  const res = await draftConversationReply(
    { db, claude: claude.client, resolveSecret: () => 'sk' },
    'locA',
    'ghost',
  )
  expect(res).toMatchObject({ ok: false, status: 404 })
  expect(claude.calls).toHaveLength(0)
})

test('400 when the client has no anthropic key', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'locA', slug: 'Alex', client_slug: 'Alex', settings: {} }]) // getById
  const claude = fakeClaude()
  const res = await draftConversationReply(
    { db, claude: claude.client, resolveSecret: () => undefined },
    'locA',
    'conv1',
  )
  expect(res).toMatchObject({ ok: false, status: 400 })
  expect(claude.calls).toHaveLength(0)
})

