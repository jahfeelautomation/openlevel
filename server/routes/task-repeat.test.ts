import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { ContactTasksRepo } from '../repos/contact-tasks-repo'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

// Repeating tasks (workflows/task-repeat/CONTEXT.md). Real SQL and routes.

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
  await db.query("INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op_zoe','zoe@example.test','Zoe Park','owner','x')")
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_zoe',$1)", [LOC])
  await db.query("INSERT INTO contacts (id, location_id, name) VALUES ('c1',$1,'Sam Sample'), ('cx',$2,'Other Person')", [LOC, OTHER])
  const app = createApp({ db, claude: { createMessage: vi.fn() }, sessionSecret: SECRET, webhookSecret: 'hook', secure: false } as any)
  const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op_zoe' }, SECRET)}`
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/loc/${LOC}/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  const all = async () =>
    db.query<any>('SELECT id, title, due_at, completed_at, repeat, repeated_from, assignee, priority FROM contact_tasks ORDER BY created_at, id')
  const make = async (body: Record<string, unknown>) => (await call('POST', 'contacts/c1/tasks', { title: 'Weekly check-in', ...body })).json.task
  const done = (id: string) => call('PATCH', `contacts/c1/tasks/${id}`, { completed: true })
  return { db, call, all, make, done }
}

const day = (iso: string | Date) => new Date(iso).toISOString().slice(0, 10)

test('marking a weekly task done makes the next one, due a week after, with the same details', async () => {
  const t = await setup()
  const first = await t.make({ dueAt: '2026-06-05T12:00:00Z', repeat: 'weekly', assigneeId: 'op_zoe', priority: 'high' })
  expect(first.repeat).toBe('weekly')
  expect((await t.done(first.id)).status).toBe(200)
  const rows = await t.all()
  expect(rows).toHaveLength(2)
  const next = rows.find((r) => r.id !== first.id)
  expect(next).toMatchObject({ title: 'Weekly check-in', repeat: 'weekly', repeated_from: first.id, assignee: 'op_zoe', priority: 'high', completed_at: null })
  expect(day(next.due_at)).toBe('2026-06-12')
})

test('daily and monthly repeat by a day and a month', async () => {
  const t = await setup()
  const d = await t.make({ dueAt: '2026-06-05T12:00:00Z', repeat: 'daily' })
  const m = await t.make({ title: 'Monthly report', dueAt: '2026-01-31T12:00:00Z', repeat: 'monthly' })
  await t.done(d.id)
  await t.done(m.id)
  const rows = await t.all()
  expect(day(rows.find((r) => r.repeated_from === d.id).due_at)).toBe('2026-06-06')
  expect(day(rows.find((r) => r.repeated_from === m.id).due_at)).toBe('2026-02-28')
})

test('marking it done twice, at once, or after reopening it makes only one next task', async () => {
  const t = await setup()
  const first = await t.make({ dueAt: '2026-06-05T12:00:00Z', repeat: 'weekly' })
  const answers = await Promise.all([t.done(first.id), t.done(first.id)])
  answers.push(await t.done(first.id))
  await t.call('PATCH', `contacts/c1/tasks/${first.id}`, { completed: false })
  answers.push(await t.done(first.id))
  expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200])
  expect((await t.all()).filter((r) => r.repeated_from === first.id)).toHaveLength(1)
})

test('a task that does not repeat makes nothing when done', async () => {
  const t = await setup()
  const once = await t.make({ dueAt: '2026-06-05T12:00:00Z' })
  expect(once.repeat).toBe('none')
  await t.done(once.id)
  expect(await t.all()).toHaveLength(1)
})

test('a repeating task with no due date makes the next one due one repeat after it was done', async () => {
  const t = await setup()
  const first = await t.make({ repeat: 'weekly' })
  await t.done(first.id)
  const rows = await t.all()
  const doneAt = new Date(rows.find((r) => r.id === first.id).completed_at)
  const next = rows.find((r) => r.repeated_from === first.id)
  expect(new Date(next.due_at).getTime() - doneAt.getTime()).toBe(7 * 86_400_000)
})

test('a person can turn repeating on or off, and only never, daily, weekly and monthly are allowed', async () => {
  const t = await setup()
  const task = await t.make({})
  expect((await t.call('PATCH', `contacts/c1/tasks/${task.id}`, { repeat: 'monthly' })).json.task.repeat).toBe('monthly')
  expect((await t.call('PATCH', `contacts/c1/tasks/${task.id}`, { repeat: 'none' })).json.task.repeat).toBe('none')
  expect((await t.call('PATCH', `contacts/c1/tasks/${task.id}`, { repeat: 'hourly' })).status).toBe(400)
  expect((await t.call('POST', 'contacts/c1/tasks', { title: 'x', repeat: 'yearly' })).status).toBe(400)
})

test("another location's task cannot be set to repeat, and marking it done there makes nothing", async () => {
  const t = await setup()
  await t.db.query("INSERT INTO contact_tasks (id, location_id, contact_id, title, repeat) VALUES ('tx',$1,'cx','Theirs','weekly')", [OTHER])
  expect((await t.call('PATCH', 'contacts/cx/tasks/tx', { repeat: 'daily' })).status).toBe(404)
  expect((await t.call('PATCH', 'contacts/cx/tasks/tx', { completed: true })).status).toBe(404)
  expect((await t.all()).filter((r) => r.repeated_from === 'tx')).toEqual([])
})

test('the repeat step itself makes nothing for a task that does not repeat, is not done, or is in another location', async () => {
  const t = await setup()
  await t.db.query(
    `INSERT INTO contact_tasks (id, location_id, contact_id, title, repeat, completed_at) VALUES
       ('once', $1, 'c1', 'Once', 'none', now()),
       ('open', $1, 'c1', 'Still open', 'weekly', NULL),
       ('tx', $2, 'cx', 'Theirs', 'weekly', now())`,
    [LOC, OTHER],
  )
  const repo = new ContactTasksRepo(t.db, LOC)
  expect(await repo.repeatNext('c1', 'once')).toBeUndefined()
  expect(await repo.repeatNext('c1', 'open')).toBeUndefined()
  expect(await repo.repeatNext('cx', 'tx')).toBeUndefined()
  expect((await t.all()).filter((r) => r.repeated_from)).toEqual([])
})
