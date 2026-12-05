import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import { PgliteDatabase } from '../db/pglite-database'
import { dispatchWorkflowEvent } from '../jobs/workflow-dispatcher'
import type { SmsMessage } from '../lib/sending/provider'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'
import { campaignsRoute } from './campaigns'
import { contactListsRoute } from './contact-lists'
import { workflowsRoute } from './workflows'

// Saved contact lists (workflows/contact-lists/CONTEXT.md). Real SQL on in-process Postgres, because what
// the SQL means is what is under test. Fakes only: a stand-in texting provider, no network, made-up numbers.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const AT = new Date('2026-06-10T12:00:00Z')
const daysAgo = (n: number) => new Date(AT.getTime() - n * 864e5).toISOString()

beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('network is blocked in tests')))
})
afterEach(() => vi.unstubAllGlobals())

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ('locA', 'A', 'locA'), ('locB', 'B', 'locB')")
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('op_a', 'a@example.test', 'Avery', 'owner', 'x'), ('op_b', 'b@example.test', 'Blake', 'owner', 'x')`,
  )
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_a', 'locA'), ('op_b', 'locB')")
  await db.query("INSERT INTO pipelines (id, location_id, name) VALUES ('p_a', 'locA', 'Sales'), ('p_b', 'locB', 'Theirs')")
  await db.query(
    `INSERT INTO pipeline_stages (id, location_id, pipeline_id, name, position) VALUES
       ('s_new', 'locA', 'p_a', 'New', 0), ('s_hot', 'locA', 'p_a', 'Hot', 1), ('s_b', 'locB', 'p_b', 'Theirs', 0)`,
  )
  const contact = (id: string, loc: string, tags: string[], created: string, extra: { owner?: string; archived?: boolean; phone?: string } = {}) =>
    db.query(
      `INSERT INTO contacts (id, location_id, name, phones, tags, owner_id, created_at, archived_at)
       VALUES ($1, $2, $1, $3, $4, $5, $6, $7)`,
      [id, loc, extra.phone ? [extra.phone] : [], tags, extra.owner ?? null, created, extra.archived ? daysAgo(1) : null],
    )
  await contact('vip', 'locA', ['vip', 'buyer'], daysAgo(200), { owner: 'op_a', phone: '+15550100101' })
  await contact('buyer', 'locA', ['buyer'], daysAgo(200), { phone: '+15550100102' })
  await contact('Vip_case', 'locA', ['VIP'], daysAgo(200), { phone: '+15550100103' })
  await contact('fresh', 'locA', [], daysAgo(1))
  await contact('gone', 'locA', ['vip', 'buyer'], daysAgo(1), { owner: 'op_a', archived: true })
  await contact('theirs', 'locB', ['vip', 'buyer'], daysAgo(1), { owner: 'op_b' })
  await db.query(
    `INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name, status) VALUES
       ('d1', 'locA', 'p_a', 's_hot', 'vip', 'Open deal', 'open'),
       ('d2', 'locA', 'p_a', 's_hot', 'buyer', 'Won deal', 'won'),
       ('d3', 'locB', 'p_b', 's_hot', 'Vip_case', 'Another location''s row', 'open')`,
  )
  // vip talked 2 days ago. buyer has only an automation's row here, and a row from another location.
  await db.query(
    `INSERT INTO timeline_events (id, location_id, contact_id, type, occurred_at, actor_type) VALUES
       ('t1', 'locA', 'vip', 'message', $1, NULL),
       ('t2', 'locA', 'buyer', 'automation_action', $2, 'automation'),
       ('t3', 'locA', 'buyer', 'note_added', $2, 'automation'),
       ('t4', 'locB', 'buyer', 'message', $2, NULL)`,
    [daysAgo(2), daysAgo(1)],
  )

  const texts: SmsMessage[] = []
  const resolveSms = async () => ({
    ok: true as const,
    sender: {
      name: 'fake-sms',
      sendSms: async (m: SmsMessage) => {
        texts.push(m)
        return { externalId: `sms-${texts.length}`, provider: 'fake-sms' }
      },
    },
  })
  const appFor = (loc: string, op: string) => {
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('operatorId', op)
      c.set('locationId', loc)
      await next()
    })
    app.route('/lists', contactListsRoute({ db, now: () => AT }))
    app.route('/campaigns', campaignsRoute({ db, resolveSms, throttleMs: 0 }))
    app.route('/workflows', workflowsRoute({ db }))
    return app
  }
  const a = appFor('locA', 'op_a')
  const call = async (app: Hono<AppEnv>, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json()) as Record<string, any> }
  }
  const matches = async (filter: unknown) => {
    const r = await call(a, 'POST', '/lists/preview', { filter })
    expect(r.status).toBe(200)
    return (r.body.sample as { id: string }[]).map((s) => s.id).sort()
  }
  const save = async (name: string, filter: unknown, app = a) => (await call(app, 'POST', '/lists', { name, filter })).body.list.id as string
  return { db, a, b: appFor('locB', 'op_b'), call, matches, save, texts }
}

test('tags match exactly, archived contacts and other locations never match', async () => {
  const t = await setup()
  expect(await t.matches({ tags: { all: ['vip', 'buyer'] } })).toEqual(['vip'])
  expect(await t.matches({ tags: { any: ['vip'] } })).toEqual(['vip']) // "VIP" is a different tag, as in campaigns
  expect(await t.matches({ tags: { any: ['buyer'], none: ['vip'] } })).toEqual(['buyer'])
  const r = await t.call(t.a, 'POST', '/lists/preview', { filter: { tags: { any: ['vip', 'buyer'] } } })
  expect(r.body.count).toBe(2)
})

test('owner: one person on the team, or nobody', async () => {
  const t = await setup()
  expect(await t.matches({ ownerId: 'op_a' })).toEqual(['vip'])
  expect(await t.matches({ ownerId: null, tags: { any: ['buyer', 'VIP'] } })).toEqual(['Vip_case', 'buyer'])
  // Someone from another team is refused, not quietly matched to no one.
  expect((await t.call(t.a, 'POST', '/lists/preview', { filter: { ownerId: 'op_b' } })).status).toBe(400)
})

test('stage: an open deal in that stage here; won deals and another location’s rows do not count', async () => {
  const t = await setup()
  expect(await t.matches({ stageId: 's_hot' })).toEqual(['vip'])
  expect((await t.call(t.a, 'POST', '/lists/preview', { filter: { stageId: 's_b' } })).status).toBe(400)
})

test('activity: automation rows and other locations never make a contact active; being added counts', async () => {
  const t = await setup()
  expect(await t.matches({ activeWithinDays: 7 })).toEqual(['fresh', 'vip'])
  expect(await t.matches({ inactiveForDays: 30 })).toEqual(['Vip_case', 'buyer'])
  expect(await t.matches({ inactiveForDays: 1, activeWithinDays: 7 })).toEqual(['vip'])
})

test('a filter is strict: no conditions, an unknown key, or a bad value is refused', async () => {
  const t = await setup()
  for (const filter of [{}, { tags: { any: [] } }, { tag: 'vip' }, { tags: { some: ['vip'] } }, { activeWithinDays: 0 }]) {
    expect((await t.call(t.a, 'POST', '/lists', { name: 'x', filter })).status).toBe(400)
  }
  expect((await t.call(t.a, 'GET', '/lists')).body.lists).toEqual([])
})

test('names are unique per location, ignoring case; another location may use the same name', async () => {
  const t = await setup()
  await t.save('VIPs', { tags: { any: ['vip'] } })
  expect((await t.call(t.a, 'POST', '/lists', { name: 'vips', filter: { ownerId: null } })).status).toBe(409)
  expect((await t.call(t.b, 'POST', '/lists', { name: 'VIPs', filter: { ownerId: null } })).status).toBe(201)
  const other = await t.save('Others', { ownerId: null })
  expect((await t.call(t.a, 'PATCH', `/lists/${other}`, { name: 'vIPs' })).status).toBe(409)
  expect((await t.call(t.a, 'PATCH', `/lists/${other}`, { name: 'Nobody owns' })).body.list.name).toBe('Nobody owns')
  const lists = (await t.call(t.a, 'GET', '/lists')).body.lists
  expect(lists.map((l: { name: string; count: number }) => [l.name, l.count])).toEqual([['Nobody owns', 3], ['VIPs', 1]])
})

test('a list is only ever seen, changed or used from its own location', async () => {
  const t = await setup()
  const id = await t.save('VIPs', { tags: { any: ['vip'] } })
  expect((await t.call(t.b, 'GET', `/lists/${id}/contacts`)).status).toBe(404)
  expect((await t.call(t.b, 'PATCH', `/lists/${id}`, { name: 'Mine now' })).status).toBe(404)
  expect((await t.call(t.b, 'DELETE', `/lists/${id}`)).status).toBe(404)
  expect((await t.call(t.b, 'POST', '/campaigns', { name: 'x', body: 'hi', audienceListId: id })).status).toBe(400)
  expect((await t.call(t.a, 'GET', `/lists/${id}/contacts`)).body).toMatchObject({ count: 1, contactIds: ['vip'] })
})

test('a campaign to a saved list sends to its members as they are when it starts, and no one else', async () => {
  const t = await setup()
  const id = await t.save('Buyers', { tags: { any: ['buyer'] } })
  expect((await t.call(t.a, 'POST', '/campaigns', { name: 'x', body: 'hi', audienceTag: 'vip', audienceListId: id })).status).toBe(400)
  const campaign = (await t.call(t.a, 'POST', '/campaigns', { name: 'Spring', body: 'Hello', audienceListId: id })).body.campaign
  // Membership changes after the campaign was made; the send uses who is in the list now.
  await t.db.query("UPDATE contacts SET tags = '{}' WHERE id = 'vip'")
  const sent = await t.call(t.a, 'POST', `/campaigns/${campaign.id}/send`)
  expect(sent.status).toBe(200)
  expect(t.texts.map((m) => m.to)).toEqual(['+15550100102'])
})

test('a campaign whose list is gone or unreadable sends to no one, never to everyone', async () => {
  const t = await setup()
  const gone = await t.save('Gone', { tags: { any: ['buyer'] } })
  const c1 = (await t.call(t.a, 'POST', '/campaigns', { name: 'One', body: 'Hello', audienceListId: gone })).body.campaign
  await t.db.query('DELETE FROM contact_lists WHERE id = $1', [gone])
  const r1 = await t.call(t.a, 'POST', `/campaigns/${c1.id}/send`)
  expect([r1.status, r1.body.error]).toEqual([409, 'That saved list no longer exists.'])

  const broken = await t.save('Broken', { tags: { any: ['buyer'] } })
  const c2 = (await t.call(t.a, 'POST', '/campaigns', { name: 'Two', body: 'Hello', audienceListId: broken })).body.campaign
  // A list saved by a newer version with a condition this one does not know.
  await t.db.query(`UPDATE contact_lists SET filter = '{"tags":{"any":["buyer"]},"city":"Phoenix"}' WHERE id = $1`, [broken])
  expect((await t.call(t.a, 'POST', `/campaigns/${c2.id}/send`)).status).toBe(409)
  expect((await t.call(t.a, 'GET', `/lists/${broken}/contacts`)).status).toBe(409)
  expect((await t.call(t.a, 'GET', '/lists')).body.lists.find((l: { id: string }) => l.id === broken)).toMatchObject({ readable: false, count: null })

  expect(t.texts).toEqual([])
  const statuses = await t.db.query<{ status: string }>("SELECT status FROM campaigns WHERE location_id = 'locA'")
  expect(statuses.map((s) => s.status)).toEqual(['draft', 'draft'])
})

test('a list a draft campaign or an automation uses cannot be deleted, and the refusal names them', async () => {
  const t = await setup()
  const id = await t.save('Buyers', { tags: { any: ['buyer'] } })
  await t.call(t.a, 'POST', '/campaigns', { name: 'Spring', body: 'Hello', audienceListId: id })
  await t.call(t.a, 'POST', '/workflows', { name: 'Welcome', triggerType: 'contact_created', triggerConfig: { listId: id } })
  const r = await t.call(t.a, 'DELETE', `/lists/${id}`)
  expect(r.status).toBe(409)
  expect(r.body.error).toBe('This list is still used by campaign "Spring", automation "Welcome". Change them to another audience first.')
  await t.db.query("UPDATE campaigns SET status = 'sent'")
  await t.db.query("UPDATE workflows SET trigger_config = '{}'")
  expect((await t.call(t.a, 'DELETE', `/lists/${id}`)).status).toBe(200)
})

test('an automation limited to a list starts only for contacts in it; a skipped event uses nothing up', async () => {
  const t = await setup()
  const id = await t.save('Buyers', { tags: { any: ['buyer'] } })
  expect((await t.call(t.a, 'POST', '/workflows', { name: 'x', triggerType: 'contact_created', triggerConfig: { listId: 'nope' } })).status).toBe(400)
  const wf = await new WorkflowsRepo(t.db, 'locA').create({ name: 'Buyers only', triggerType: 'tag_added', triggerConfig: { tag: 'go', listId: id } })
  await new WorkflowsRepo(t.db, 'locA').update(wf.id, { status: 'live' })
  await new WorkflowActionsRepo(t.db, 'locA').replaceAll(wf.id, [{ type: 'add_tag', config: { tag: 'started' } }])
  const deps = { db: t.db, now: () => AT }
  const event = (contactId: string) => ({ locationId: 'locA', triggerType: 'tag_added' as const, contactId, tag: 'go', eventKey: `k-${contactId}` })

  expect(await dispatchWorkflowEvent(deps, event('Vip_case'))).toEqual([])
  expect((await dispatchWorkflowEvent(deps, event('buyer'))).map((r) => r.contact_id)).toEqual(['buyer'])
  // The same event again once they are in the list does start it: the skip saved nothing.
  await t.db.query("UPDATE contacts SET tags = '{buyer}' WHERE id = 'Vip_case'")
  expect((await dispatchWorkflowEvent(deps, event('Vip_case'))).map((r) => r.contact_id)).toEqual(['Vip_case'])
  // An archived contact is never in a list.
  expect(await dispatchWorkflowEvent(deps, event('gone'))).toEqual([])
})

test('an automation whose list is unreadable starts for no one', async () => {
  const t = await setup()
  const id = await t.save('Buyers', { tags: { any: ['buyer'] } })
  const wf = await new WorkflowsRepo(t.db, 'locA').create({ name: 'x', triggerType: 'contact_created', triggerConfig: { listId: id } })
  await new WorkflowsRepo(t.db, 'locA').update(wf.id, { status: 'live' })
  await new WorkflowActionsRepo(t.db, 'locA').replaceAll(wf.id, [{ type: 'add_tag', config: { tag: 'started' } }])
  await t.db.query(`UPDATE contact_lists SET filter = '{"tags":{"any":["buyer"]},"future":true}'`)
  expect(await dispatchWorkflowEvent({ db: t.db }, { locationId: 'locA', triggerType: 'contact_created', contactId: 'buyer', eventKey: 'k1' })).toEqual([])
})

test('the dry run says whether the contact is in the automation’s list', async () => {
  const t = await setup()
  const id = await t.save('Buyers', { tags: { any: ['buyer'] } })
  const wf = (await t.call(t.a, 'POST', '/workflows', { name: 'x', triggerType: 'contact_created', triggerConfig: { listId: id } })).body.workflow
  const notice = async (contactId: string) => (await t.call(t.a, 'POST', `/workflows/${wf.id}/preview`, { contactId })).body.listNotice
  expect(await notice('buyer')).toBe('They are in the list "Buyers", so it would start for them.')
  expect(await notice('fresh')).toBe('They are not in the list "Buyers" right now, so this automation would not start for them.')
})
