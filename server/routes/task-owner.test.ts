import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

// Task owner and priority (workflows/task-owner/CONTEXT.md). Real SQL and routes.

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
  await db.query("INSERT INTO contacts (id, location_id, name) VALUES ('c1',$1,'Sam Sample'), ('cx',$2,'Other Person')", [LOC, OTHER])
  const claude = { createMessage: vi.fn() }
  const app = createApp({ db, claude, sessionSecret: SECRET, webhookSecret: 'hook', secure: false } as any)
  const as = (who: string) => `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}`
  const call = async (method: string, path: string, body?: unknown, who = 'op_zoe', loc = LOC) => {
    const res = await app.request(`/api/loc/${loc}/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: as(who) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  const row = async (id: string) => (await db.query<any>('SELECT * FROM contact_tasks WHERE id=$1', [id]))[0]
  return { db, call, row }
}

test('a new task can have an owner on this team and a priority, and they are saved', async () => {
  const t = await setup()
  const r = await t.call('POST', 'contacts/c1/tasks', { title: 'Call back', assigneeId: 'op_al', priority: 'high' })
  expect(r.status).toBe(201)
  expect(r.json.task).toMatchObject({ assignee: 'op_al', priority: 'high' })
  expect(await t.row(r.json.task.id)).toMatchObject({ assignee: 'op_al', priority: 'high' })
})

test('a task with no owner or priority has nobody and normal', async () => {
  const t = await setup()
  const r = await t.call('POST', 'contacts/c1/tasks', { title: 'Call back' })
  expect(r.json.task).toMatchObject({ assignee: null, priority: 'normal' })
})

test('an owner who is not on this team is refused, and nothing is saved', async () => {
  const t = await setup()
  const made = await t.call('POST', 'contacts/c1/tasks', { title: 'Call back', assigneeId: 'op_out' })
  expect(made).toMatchObject({ status: 400, json: { error: 'Pick someone on this team.' } })
  expect(await t.db.query('SELECT id FROM contact_tasks')).toEqual([])
  const ok = await t.call('POST', 'contacts/c1/tasks', { title: 'Call back', assigneeId: 'op_al' })
  const changed = await t.call('PATCH', `contacts/c1/tasks/${ok.json.task.id}`, { assigneeId: 'op_out' })
  expect(changed).toMatchObject({ status: 400, json: { error: 'Pick someone on this team.' } })
  expect((await t.row(ok.json.task.id)).assignee).toBe('op_al')
})

test('a person can change the owner and priority, or clear the owner', async () => {
  const t = await setup()
  const { json } = await t.call('POST', 'contacts/c1/tasks', { title: 'Call back', assigneeId: 'op_al' })
  const id = json.task.id
  expect((await t.call('PATCH', `contacts/c1/tasks/${id}`, { assigneeId: 'op_zoe', priority: 'low' })).json.task).toMatchObject({
    assignee: 'op_zoe',
    priority: 'low',
  })
  expect((await t.call('PATCH', `contacts/c1/tasks/${id}`, { assigneeId: null })).json.task.assignee).toBeNull()
  expect((await t.row(id)).priority).toBe('low')
})

test('only low, normal and high are priorities', async () => {
  const t = await setup()
  expect((await t.call('POST', 'contacts/c1/tasks', { title: 'Call back', priority: 'urgent' })).status).toBe(400)
  const { json } = await t.call('POST', 'contacts/c1/tasks', { title: 'Call back' })
  expect((await t.call('PATCH', `contacts/c1/tasks/${json.task.id}`, { priority: 'top' })).status).toBe(400)
  expect((await t.row(json.task.id)).priority).toBe('normal')
})

test('the task list shows each task owner and priority', async () => {
  const t = await setup()
  await t.call('POST', 'contacts/c1/tasks', { title: 'Call back', assigneeId: 'op_al', priority: 'high' })
  const r = await t.call('GET', 'tasks')
  expect(r.json.tasks).toEqual([expect.objectContaining({ title: 'Call back', assignee: 'op_al', priority: 'high' })])
})

test("another location's task cannot be given an owner", async () => {
  const t = await setup()
  await t.db.query("INSERT INTO contact_tasks (id, location_id, contact_id, title) VALUES ('tx',$1,'cx','Theirs')", [OTHER])
  expect((await t.call('PATCH', 'contacts/cx/tasks/tx', { assigneeId: 'op_al' })).status).toBe(404)
  expect((await t.row('tx')).assignee).toBeNull()
})

test("a task cannot be added to another location's contact", async () => {
  const t = await setup()
  expect((await t.call('POST', 'contacts/cx/tasks', { title: 'Sneak in' })).status).toBe(404)
  expect(await t.db.query('SELECT id FROM contact_tasks')).toEqual([])
})
