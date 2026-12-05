import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { handleAgentReply } from '../jobs/agent-reply'
import type { ChatwootSendParams } from '../lib/chatwoot-client'
import { renderTemplate } from '../lib/merge-fields'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

// Editing a contact's name, phone or email (workflows/contact-edit/CONTEXT.md).
// Real SQL and real routes. Only the AI and the message provider are stand-ins.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
const LOC = 'loc_test'
const OTHER = 'loc_other'

beforeEach(() => {
  vi.stubEnv('TEST_ANTHROPIC_API_KEY', 'stub')
  vi.stubEnv('TEST_CHATWOOT_API_TOKEN', 'stub')
})
afterEach(() => vi.unstubAllEnvs())

interface Saved {
  id: string
  name: string | null
  first_name: string | null
  last_name: string | null
  phones: string[]
  emails: string[]
  match_key: string | null
  archived_at: string | null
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
       ('op_out','out@example.test','Olga Out','owner','x')`,
  )
  await db.query(
    `INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_zoe',$1), ('op_out',$2)`,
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
  const call = async (method: string, path: string, body?: unknown, who = 'op_zoe', loc = LOC) => {
    const res = await app.request(`/api/loc/${loc}/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: as(who) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  /** A customer text through the real webhook, from a phone number. */
  const customerTexts = async (id: string, conv: string, phone: string, content: string) => {
    const res = await app.request('/api/webhooks/chatwoot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-secret': 'hook' },
      body: JSON.stringify({
        event: 'message_created',
        message_type: 'incoming',
        id,
        content,
        conversation: { id: conv },
        inbox: { id: '1' },
        sender: { name: 'Texting Person', phone_number: phone },
      }),
    })
    const { conversationId } = (await res.json()) as { conversationId: string }
    const [row] = await db.query<{ contact_id: string }>('SELECT contact_id FROM conversations WHERE id=$1', [conversationId])
    return { conv: conversationId, contactId: row!.contact_id }
  }
  /** A contact made the way a person adds one in the app. */
  const addContact = async (fields: { name?: string; phone?: string; email?: string }, loc = LOC, who = 'op_zoe') => {
    const r = await call('POST', 'contacts', fields, who, loc)
    expect(r.status).toBe(201)
    return r.json.contact.id as string
  }
  const saved = async (id: string) =>
    (await db.query<Saved>('SELECT * FROM contacts WHERE id=$1', [id]))[0]!
  const editRows = async (id: string) =>
    (await call('GET', `contacts/${id}`)).json.timeline.filter((r: { type: string }) => r.type === 'contact_edited')
  /** What the edit form loaded: the values a person saw before changing them. */
  const wasOf = async (id: string) => {
    const c = await saved(id)
    return { name: c.name, phone: c.phones[0] ?? null, email: c.emails[0] ?? null }
  }
  return { db, deps, call, customerTexts, addContact, saved, editRows, wasOf }
}

test('saves a phone and email the way a customer text would, so the next text from the new number finds this contact', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  const r = await t.call('PATCH', `contacts/${id}`, {
    phone: '(555) 010-0456',
    email: '  Mia.Sample@Example.TEST ',
    was: await t.wasOf(id),
  })
  expect(r.status).toBe(200)
  const c = await t.saved(id)
  expect(c.phones).toEqual(['+15550100456'])
  expect(c.emails).toEqual(['mia.sample@example.test'])
  expect(c.match_key).toBe(`${LOC}|phone|+15550100456`)

  const fromNew = await t.customerTexts('m1', 'conv-new', '+1 555 010 0456', 'New number, same me')
  expect(fromNew.contactId).toBe(id)
  const fromOld = await t.customerTexts('m2', 'conv-old', '+15550100111', 'Old number')
  expect(fromOld.contactId).not.toBe(id)
})

test('changes only the main phone and email; other saved numbers stay, and clearing the main one moves the next one up', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Two Phones', phone: '+15550100111' })
  await t.db.query("UPDATE contacts SET phones = ARRAY['+15550100111','+15550100222'] WHERE id=$1", [id])

  expect((await t.call('PATCH', `contacts/${id}`, { phone: '555 010 0333', was: await t.wasOf(id) })).status).toBe(200)
  expect((await t.saved(id)).phones).toEqual(['+15550100333', '+15550100222'])

  expect((await t.call('PATCH', `contacts/${id}`, { phone: '', was: await t.wasOf(id) })).status).toBe(200)
  const c = await t.saved(id)
  expect(c.phones).toEqual(['+15550100222'])
  expect(c.match_key).toBe(`${LOC}|phone|+15550100222`)
})

test('a new name replaces the old first and last name everywhere they are used', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  await t.db.query("UPDATE contacts SET first_name='Mia', last_name='Sample' WHERE id=$1", [id])

  expect((await t.call('PATCH', `contacts/${id}`, { name: '  Maria Lopez ', was: await t.wasOf(id) })).status).toBe(200)
  const c = await t.saved(id)
  expect(c).toMatchObject({ name: 'Maria Lopez', first_name: null, last_name: null })
  const page = (await t.call('GET', `contacts/${id}`)).json.contact
  expect(renderTemplate('Hi {{first_name}} {{last_name}}', page)).toBe('Hi Maria Lopez')
})

test('refuses a phone or email another contact here already has, archived ones too, names it, and changes nothing', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  const riley = await t.addContact({ name: 'Riley Other', phone: '+15550100222', email: 'riley@example.test' })
  const gone = await t.addContact({ name: 'Old Archived', phone: '+15550100999' })
  expect((await t.call('DELETE', `contacts/${gone}`)).status).toBe(200)
  const before = await t.saved(id)

  const phone = await t.call('PATCH', `contacts/${id}`, { phone: '555-010-0222', was: await t.wasOf(id) })
  expect(phone.status).toBe(409)
  expect(phone.json).toMatchObject({ error: 'Riley Other already has this phone number.', duplicate: { id: riley, name: 'Riley Other', archived: false } })

  const email = await t.call('PATCH', `contacts/${id}`, { email: 'RILEY@example.test', was: await t.wasOf(id) })
  expect(email.status).toBe(409)
  expect(email.json.duplicate).toMatchObject({ id: riley })

  const archived = await t.call('PATCH', `contacts/${id}`, { phone: '5550100999', was: await t.wasOf(id) })
  expect(archived.status).toBe(409)
  expect(archived.json).toMatchObject({ error: 'Old Archived (deleted) already has this phone number.', duplicate: { id: gone, archived: true } })

  expect(await t.saved(id)).toEqual(before)
  expect(await t.editRows(id)).toHaveLength(0)
})

test('the same phone in another location does not count, and that contact is never named', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  await t.addContact({ name: 'Elsewhere Person', phone: '+15550100777' }, OTHER, 'op_out')
  const r = await t.call('PATCH', `contacts/${id}`, { phone: '5550100777', was: await t.wasOf(id) })
  expect(r.status).toBe(200)
  expect(JSON.stringify(r.json)).not.toContain('Elsewhere')
})

test('refuses an edit that would leave no name, phone or email, or a number or email that cannot work', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  const before = await t.saved(id)
  const was = await t.wasOf(id)

  const empty = await t.call('PATCH', `contacts/${id}`, { name: ' ', phone: '', was })
  expect(empty).toMatchObject({ status: 400, json: { error: 'Keep a name, phone or email.' } })
  const short = await t.call('PATCH', `contacts/${id}`, { phone: '555-0101', was })
  expect(short).toMatchObject({ status: 400, json: { error: 'Enter the full phone number, with area code.' } })
  const email = await t.call('PATCH', `contacts/${id}`, { email: 'mia at example', was })
  expect(email).toMatchObject({ status: 400, json: { error: 'Enter an email like name@example.com.' } })
  const nothing = await t.call('PATCH', `contacts/${id}`, { was })
  expect(nothing.status).toBe(400)

  expect(await t.saved(id)).toEqual(before)
})

test('refuses to overwrite a change someone else saved first, and returns what the contact says now', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  const seen = await t.wasOf(id)
  expect((await t.call('PATCH', `contacts/${id}`, { name: 'Mia Changed', was: seen })).status).toBe(200)

  const late = await t.call('PATCH', `contacts/${id}`, { name: 'Mia Late', was: seen })
  expect(late.status).toBe(409)
  expect(late.json).toMatchObject({ error: 'Someone else changed this contact. Here is what it says now.', contact: { name: 'Mia Changed' } })
  expect((await t.saved(id)).name).toBe('Mia Changed')
  expect(await t.editRows(id)).toHaveLength(1)
})

test('a tag added in another tab does not block the edit', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  const seen = await t.wasOf(id)
  await t.call('POST', `contacts/${id}/tags`, { tag: 'vip' })
  expect((await t.call('PATCH', `contacts/${id}`, { name: 'Mia Tagged', was: seen })).status).toBe(200)
})

test('the same edit sent twice at once saves one change and one activity row', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  const body = { name: 'Mia Twice', phone: '5550100456', was: await t.wasOf(id) }
  const [a, b] = await Promise.all([t.call('PATCH', `contacts/${id}`, body), t.call('PATCH', `contacts/${id}`, body)])
  expect([a.status, b.status]).toEqual([200, 200])
  expect(await t.editRows(id)).toHaveLength(1)
  expect((await t.call('PATCH', `contacts/${id}`, body)).status).toBe(200)
  expect(await t.editRows(id)).toHaveLength(1)
})

test('saving without changing anything saves nothing', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  const r = await t.call('PATCH', `contacts/${id}`, { name: 'Mia Sample', phone: '(555) 010-0111', was: await t.wasOf(id) })
  expect(r.status).toBe(200)
  expect(await t.editRows(id)).toHaveLength(0)
})

test('each saved edit adds one activity row with what changed, from what to what, made by that person', async () => {
  const t = await setup()
  const id = await t.addContact({ name: 'Mia Sample', phone: '+15550100111' })
  await t.call('PATCH', `contacts/${id}`, { name: 'Maria Lopez', phone: '5550100456', email: 'maria@example.test', was: await t.wasOf(id) })
  const [row] = await t.editRows(id)
  expect(row).toMatchObject({
    type: 'contact_edited',
    actor_type: 'person',
    actor_name: 'Zoe Park',
    payload: {
      changes: [
        { field: 'name', from: 'Mia Sample', to: 'Maria Lopez' },
        { field: 'phone', from: '+15550100111', to: '+15550100456' },
        { field: 'email', from: null, to: 'maria@example.test' },
      ],
    },
  })
})

test('a contact in another location cannot be edited or found', async () => {
  const t = await setup()
  const theirs = await t.addContact({ name: 'Elsewhere Person', phone: '+15550100777' }, OTHER, 'op_out')
  const r = await t.call('PATCH', `contacts/${theirs}`, { name: 'Hijacked', was: { name: 'Elsewhere Person', phone: '+15550100777', email: null } })
  expect(r.status).toBe(404)
  expect((await t.saved(theirs)).name).toBe('Elsewhere Person')
})

test('an edit and its old values never reach the assistant', async () => {
  const t = await setup()
  const { contactId, conv } = await t.customerTexts('m1', 'conv-1', '+15550100111', 'Hello there')
  await t.call('PATCH', `contacts/${contactId}`, { name: 'Renamed Person', email: 'secret.old@example.test', was: await t.wasOf(contactId) })
  await t.call('PATCH', `contacts/${contactId}`, { email: 'new.one@example.test', was: await t.wasOf(contactId) })
  await t.customerTexts('m2', 'conv-1', '+15550100111', 'Still there?')
  expect(conv).toBeTruthy()
  const calls = (t.deps.claude.createMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls
  expect(calls.length).toBeGreaterThan(1)
  const seen = JSON.stringify(calls.at(-1))
  expect(seen).toContain('Still there?')
  expect(seen).not.toMatch(/secret\.old|new\.one|contact_edited|Texting Person/)
})
